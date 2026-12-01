"""Painel web + API REST + servidor MCP (HTTP) + agendador em um único processo."""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .. import db, pipeline, publishing, service, trends
from ..clips import service as clip_service
from ..config import env
from ..mcp_server import mcp
from ..scheduling import best_times
from ..youtube import client as yt

log = logging.getLogger(__name__)
STATIC = Path(__file__).parent / "static"


# ---------------------------------------------------------------- agendador

def _safe(fn):
    def wrapper():
        try:
            fn()
        except Exception:  # noqa: BLE001
            log.exception("Job %s falhou", fn.__name__)
    wrapper.__name__ = fn.__name__
    return wrapper


def build_scheduler() -> BackgroundScheduler:
    sched = BackgroundScheduler()
    opts = {"max_instances": 1, "coalesce": True}
    sched.add_job(_safe(pipeline.work_tick), "interval", seconds=20, id="worker", **opts)
    sched.add_job(_safe(pipeline.autopilot_tick), "interval", minutes=30, id="autopilot", **opts)
    sched.add_job(_safe(pipeline.refresh_stats), "interval", hours=3, id="stats", **opts)
    sched.add_job(_safe(pipeline.cleanup_files), "interval", hours=24, id="cleanup", **opts)
    return sched


# ---------------------------------------------------------------- estúdio de clipe

class StudioIsolationMiddleware:
    """O Estúdio de Clipe roda o Whisper com várias threads (SharedArrayBuffer), o que exige isolamento entre origens."""

    PREFIX = "/static/estudio/"

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith(self.PREFIX):
            return await self.app(scope, receive, send)

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                message["headers"] = list(message.get("headers") or []) + [
                    (b"cross-origin-opener-policy", b"same-origin"),
                    (b"cross-origin-embedder-policy", b"credentialless"),
                ]
            await send(message)

        await self.app(scope, receive, send_with_headers)


# ---------------------------------------------------------------- autenticação simples por token

class TokenMiddleware:
    OPEN_PREFIXES = ("/static/", "/estudio", "/api/youtube/callback", "/favicon.ico")

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        token = env().dashboard_token
        if token and scope["type"] == "http":
            path = scope["path"]
            if path != "/" and not path.startswith(self.OPEN_PREFIXES):
                headers = dict(scope.get("headers") or [])
                auth = headers.get(b"authorization", b"").decode()
                qs = scope.get("query_string", b"").decode()
                if auth != f"Bearer {token}" and f"token={token}" not in qs:
                    await send({"type": "http.response.start", "status": 401,
                                "headers": [(b"content-type", b"application/json")]})
                    await send({"type": "http.response.body", "body": b'{"detail":"token invalido"}'})
                    return
        await self.app(scope, receive, send)


# ---------------------------------------------------------------- modelos da API

class SceneIn(BaseModel):
    narration: str
    visual_query: str = "dark atmosphere"


class VideoIn(BaseModel):
    channel_id: int
    kind: Literal["short", "long"]
    topic: str | None = None
    title: str | None = None
    description: str | None = None
    tags: list[str] | None = None
    scenes: list[SceneIn] | None = None
    thumbnail_text: str | None = None
    is_fiction: bool = False
    scheduled_at: str | None = None


class VideoPatch(BaseModel):
    title: str | None = None
    description: str | None = None
    tags: list[str] | None = None
    thumbnail_text: str | None = None
    scheduled_at: str | None = None
    scenes: list[SceneIn] | None = None


class ChannelIn(BaseModel):
    name: str
    preset: str | None = None
    settings: dict | None = None
    notes: str | None = None


class ChannelPatch(BaseModel):
    name: str | None = None
    active: bool | None = None
    notes: str | None = None
    settings: dict | None = None


class CloneIn(BaseModel):
    name: str


class MoveIn(BaseModel):
    channel_id: int


class SeriesIn(BaseModel):
    parts: int = 3
    kind: Literal["short", "long"] = "short"
    topic: str | None = None
    angle: str | None = None
    is_fiction: bool = False
    start_date: str | None = None
    fmt: Literal["narrated", "novela"] | None = None


class PostedIn(BaseModel):
    platform: Literal["tiktok", "kwai", "instagram", "youtube"]
    url: str | None = None


class PostStatsIn(BaseModel):
    views: int | None = None
    likes: int | None = None
    comments: int | None = None
    shares: int | None = None


class YouTubeScanIn(BaseModel):
    keywords: list[str] | None = None
    region: str = "BR"
    language: str = "pt"
    days: int = 14
    per_keyword: int = 25


class SocialScanIn(BaseModel):
    platforms: list[str] | None = None
    focus: str = ""
    market: str = "Brasil"


# ---------------------------------------------------------------- app

def create_app(start_scheduler: bool = True) -> FastAPI:
    mcp_app = mcp.streamable_http_app(streamable_http_path="/mcp", host=env().host)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        pipeline.recover_interrupted()
        clip_service.recover_interrupted()
        sched = None
        if start_scheduler:
            sched = build_scheduler()
            sched.start()
            sched.add_job(_safe(pipeline.autopilot_tick), id="autopilot_boot")  # roda já na partida
        async with mcp.session_manager.run():
            yield
        if sched:
            sched.shutdown(wait=False)

    app = FastAPI(title="Dark Generator", lifespan=lifespan)
    app.add_middleware(TokenMiddleware)
    app.add_middleware(StudioIsolationMiddleware)

    @app.exception_handler(ValueError)
    async def value_error(_: Request, exc: ValueError):
        return JSONResponse({"detail": str(exc)}, status_code=400)

    def _video_or_404(video_id: int) -> dict:
        v = db.get_video(video_id)
        if not v:
            raise HTTPException(404, "Vídeo não encontrado")
        return v

    # ---------- geral
    @app.get("/api/portfolio")
    def portfolio():
        return service.portfolio()

    @app.get("/api/env")
    def env_status():
        return service.env_status()

    @app.get("/api/presets")
    def presets():
        return service.list_presets()

    @app.get("/api/activity")
    def activity(limit: int = 50, channel_id: int | None = None):
        return db.recent_activity(limit, channel_id=channel_id)

    @app.get("/api/compare")
    def compare():
        return service.compare_channels()

    @app.post("/api/plan")
    def plan_all():
        if not pipeline.has_claude():
            raise HTTPException(400, "Configure ANTHROPIC_API_KEY para o piloto automático.")
        return service.summaries(pipeline.plan())

    @app.post("/api/stats/refresh")
    def refresh_all():
        return pipeline.refresh_stats()

    # ---------- séries
    @app.get("/api/series")
    def series_list(channel_id: int | None = None, status: str | None = None):
        return service.list_series(channel_id, status)

    @app.post("/api/channels/{channel_id}/series")
    def series_create(channel_id: int, body: SeriesIn):
        return service.create_series(channel_id, **body.model_dump())

    @app.get("/api/series/{series_id}")
    def series_get(series_id: int):
        return service.get_series(series_id)

    @app.post("/api/series/{series_id}/retry")
    def series_retry(series_id: int):
        s = pipeline.retry_series(series_id)
        if not s:
            raise HTTPException(404, "Série não encontrada")
        return service.series_summary(s)

    @app.post("/api/series/{series_id}/cancel")
    def series_cancel(series_id: int):
        s = pipeline.cancel_series(series_id)
        if not s:
            raise HTTPException(404, "Série não encontrada")
        return service.series_summary(s)

    # ---------- tendências
    @app.get("/api/trends")
    def trend_scans(limit: int = 30):
        return trends.list_scans(limit)

    @app.get("/api/trends/keywords")
    def trend_keywords():
        return trends.DEFAULT_KEYWORDS

    @app.get("/api/trends/{scan_id}")
    def trend_scan(scan_id: int):
        return trends.get_scan(scan_id)

    @app.post("/api/trends/youtube")
    def scan_youtube(body: YouTubeScanIn):
        try:
            return trends.scan_youtube(**body.model_dump())
        except RuntimeError as e:
            raise HTTPException(400, str(e)) from e

    @app.post("/api/trends/social")
    def scan_social(body: SocialScanIn):
        if not pipeline.has_claude():
            raise HTTPException(400, "Configure ANTHROPIC_API_KEY para a varredura das redes.")
        return trends.scan_social(**body.model_dump())

    # ---------- canais
    @app.get("/api/channels")
    def channels():
        return service.portfolio()["channels"]

    @app.post("/api/channels")
    def create_channel(body: ChannelIn):
        return service.channel_public(service.create_channel(body.name, body.preset, body.settings, body.notes))

    @app.get("/api/channels/{channel_id}")
    def channel(channel_id: int):
        return service.overview(channel_id)

    @app.patch("/api/channels/{channel_id}")
    def patch_channel(channel_id: int, body: ChannelPatch):
        return service.channel_public(service.update_channel(channel_id, **body.model_dump()))

    @app.delete("/api/channels/{channel_id}")
    def delete_channel(channel_id: int, confirm: str):
        ch = service.require_channel(channel_id)
        if confirm.strip() != ch["name"]:
            raise HTTPException(400, "Digite o nome exato do canal para confirmar.")
        service.delete_channel(channel_id)
        return {"ok": True}

    @app.post("/api/channels/{channel_id}/clone")
    def clone_channel(channel_id: int, body: CloneIn):
        return service.channel_public(service.clone_channel(channel_id, body.name))

    @app.get("/api/channels/{channel_id}/health")
    def health(channel_id: int):
        return service.channel_health(channel_id)

    @app.get("/api/channels/{channel_id}/best-times")
    def times(channel_id: int, kind: Literal["short", "long"] = "short"):
        ch = service.require_channel(channel_id)
        return {**best_times.heatmap(ch, kind), "next_slots": service.upcoming_slots(channel_id, kind, 7)}

    @app.get("/api/channels/{channel_id}/analytics")
    def analytics(channel_id: int):
        return service.analytics(channel_id)

    @app.post("/api/channels/{channel_id}/plan")
    def plan(channel_id: int):
        if not pipeline.has_claude():
            raise HTTPException(400, "Configure ANTHROPIC_API_KEY para o piloto automático.")
        return service.summaries(pipeline.plan(channel_id))

    @app.post("/api/channels/{channel_id}/ideas")
    def ideas(channel_id: int, kind: Literal["short", "long"] = "short", count: int = 6):
        if not pipeline.has_claude():
            raise HTTPException(400, "Configure ANTHROPIC_API_KEY para gerar ideias.")
        from ..content import writer

        ch = service.require_channel(channel_id)
        return [i.model_dump() for i in writer.generate_ideas(ch, count, kind, db.recent_topics(channel_id))]

    @app.post("/api/channels/{channel_id}/stats/refresh")
    def refresh(channel_id: int):
        return pipeline.refresh_stats(channel_id)

    @app.post("/api/channels/{channel_id}/retry-failed")
    def retry_failed(channel_id: int):
        return {"requeued": len(pipeline.retry_failed(channel_id))}

    # ---------- YouTube OAuth (por canal)
    def _redirect_uri(request: Request) -> str:
        base = env().public_base_url.rstrip("/") or str(request.base_url).rstrip("/")
        return f"{base}/api/youtube/callback"

    @app.post("/api/youtube/client-secret")
    async def upload_secret(file: UploadFile = File(...)):
        yt.save_client_secret(await file.read())
        return {"ok": True}

    @app.post("/api/channels/{channel_id}/youtube/client-secret")
    async def upload_channel_secret(channel_id: int, file: UploadFile = File(...)):
        service.require_channel(channel_id)
        yt.save_client_secret(await file.read(), channel_id)
        return {"ok": True}

    @app.delete("/api/channels/{channel_id}/youtube/client-secret")
    def delete_channel_secret(channel_id: int):
        yt.remove_channel_secret(channel_id)
        return {"ok": True}

    @app.get("/api/channels/{channel_id}/youtube/connect")
    def connect(channel_id: int, request: Request, redirect: bool = False):
        service.require_channel(channel_id)
        try:
            url = yt.start_auth(channel_id, _redirect_uri(request))
        except Exception as e:  # noqa: BLE001
            raise HTTPException(400, str(e)) from e
        return RedirectResponse(url) if redirect else {"url": url}

    @app.get("/api/youtube/callback")
    def callback(state: str, code: str | None = None, error: str | None = None):
        if error or not code:
            return HTMLResponse(f"<p>Autorização cancelada: {error}</p><a href='/'>Voltar</a>")
        try:
            channel_id = yt.finish_auth(state, code)
            info = yt.channel_info(channel_id)
            dup = [c for c in db.list_channels() if c["youtube_channel_id"] == info["id"] and c["id"] != channel_id]
            db.update_channel(channel_id, youtube_channel_id=info["id"], youtube_title=info["title"],
                              youtube_thumb=info["thumbnail"], subscribers=info["subscribers"],
                              views=info["views"], video_count=info["videos"], stats_updated_at=db.now_utc())
            db.log(f"YouTube conectado: {info['title']}", channel_id=channel_id)
            if dup:
                db.log(f"Atenção: o canal '{info['title']}' também está conectado em '{dup[0]['name']}'",
                       "warning", channel_id=channel_id)
        except Exception as e:  # noqa: BLE001
            return HTMLResponse(f"<p>Falha ao conectar: {e}</p><a href='/'>Voltar</a>", status_code=400)
        return RedirectResponse(f"/#c{channel_id}/config")

    @app.post("/api/channels/{channel_id}/youtube/disconnect")
    def disconnect(channel_id: int):
        yt.disconnect(channel_id)
        db.log("YouTube desconectado", "warning", channel_id=channel_id)
        return {"ok": True}

    # ---------- vídeos
    @app.get("/api/videos")
    def videos(status: str | None = None, kind: str | None = None, channel_id: int | None = None,
               limit: int = 100, offset: int = 0):
        statuses = status.split(",") if status else None
        return service.summaries(db.list_videos(status=statuses, kind=kind, channel_id=channel_id,
                                                limit=limit, offset=offset))

    @app.post("/api/videos")
    def create_video(body: VideoIn):
        return service.video_summary(service.create_video(**body.model_dump()))

    @app.get("/api/videos/{video_id}")
    def video(video_id: int):
        v = _video_or_404(video_id)
        return {**v, **service.video_summary(v),
                "has_file": bool(v.get("video_path") and Path(v["video_path"]).exists())}

    @app.patch("/api/videos/{video_id}")
    def patch_video(video_id: int, body: VideoPatch):
        return service.video_summary(service.update_video(video_id, **body.model_dump()))

    @app.post("/api/videos/{video_id}/approve")
    def approve(video_id: int):
        return service.video_summary(service.approve(video_id))

    @app.post("/api/videos/{video_id}/retry")
    def retry(video_id: int):
        return service.video_summary(pipeline.retry(_video_or_404(video_id)["id"]))

    @app.post("/api/videos/{video_id}/rerender")
    def rerender(video_id: int):
        v = pipeline.rerender(video_id)
        if not v:
            raise HTTPException(400, "Só é possível renderizar de novo antes do upload e com roteiro pronto.")
        return service.video_summary(v)

    @app.post("/api/videos/{video_id}/move")
    def move(video_id: int, body: MoveIn):
        return service.video_summary(service.move_video(video_id, body.channel_id))

    @app.delete("/api/videos/{video_id}")
    def delete_video(video_id: int):
        pipeline.remove(video_id)
        return {"ok": True}

    @app.get("/media/{video_id}/{what}")
    def media(video_id: int, what: Literal["video", "thumb"], download: bool = False):
        v = db.get_video(video_id)
        path = v and v.get("video_path" if what == "video" else "thumb_path")
        if not path or not Path(path).exists():
            raise HTTPException(404, "Arquivo não encontrado")
        if download:
            import re as _re
            import unicodedata

            base = unicodedata.normalize("NFKD", v.get("title") or f"video-{video_id}").encode("ascii", "ignore").decode()
            slug = _re.sub(r"[^a-zA-Z0-9]+", "-", base).strip("-").lower()[:60] or f"video-{video_id}"
            return FileResponse(path, filename=f"{slug}{Path(path).suffix}")
        return FileResponse(path)

    # ---------- publicação manual
    @app.get("/api/post-queue")
    def post_queue(channel_id: int | None = None, limit: int = 50):
        return publishing.ready_queue(channel_id, limit)

    @app.get("/api/videos/{video_id}/post-kit")
    def post_kit(video_id: int):
        return publishing.post_kit(video_id)

    @app.post("/api/videos/{video_id}/posted")
    def posted(video_id: int, body: PostedIn):
        return publishing.mark_posted(video_id, body.platform, body.url)

    @app.delete("/api/videos/{video_id}/posted/{platform}")
    def unposted(video_id: int, platform: str):
        return publishing.unmark_posted(video_id, platform)

    @app.patch("/api/videos/{video_id}/posted/{platform}")
    def post_stats(video_id: int, platform: str, body: PostStatsIn):
        return publishing.update_stats(video_id, platform, **body.model_dump())

    @app.get("/api/platform-stats")
    def platform_stats(channel_id: int | None = None):
        return publishing.platform_stats(channel_id)

    @app.get("/api/elevenlabs/voices")
    def eleven_voices(search: str | None = None):
        from ..media.tts import list_eleven_voices

        try:
            return list_eleven_voices(search)
        except RuntimeError as e:
            raise HTTPException(400, str(e)) from e

    # ---------- painel
    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(STATIC / "index.html")

    # ---------- clipes de música (criados pelo MCP)
    @app.get("/clips/{clip_id}/files/{name}")
    def clip_file(clip_id: str, name: str):
        try:
            path = clip_service.file_path(clip_id, name)
        except ValueError as e:
            raise HTTPException(404, str(e)) from e
        return FileResponse(path, filename=name)

    @app.post("/clips/uploads")
    async def clip_upload(request: Request, filename: str | None = None):
        """Envia um arquivo inteiro (corpo da requisição) para usar em clip_create via upload_id."""
        import anyio

        chunks = []
        size = 0
        limit = env().clips_max_input_mb * 1024 * 1024
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit:
                raise HTTPException(413, f"arquivo maior que {env().clips_max_input_mb} MB")
            chunks.append(chunk)
        try:
            return await anyio.to_thread.run_sync(lambda: clip_service.upload_stream(chunks, filename))
        except ValueError as e:
            raise HTTPException(400, str(e)) from e

    @app.get("/api/clips")
    def clip_list(limit: int = 50):
        return clip_service.list_clips(limit)

    @app.get("/estudio", include_in_schema=False)
    def studio():
        return RedirectResponse("/static/estudio/")

    app.mount("/static/estudio", StaticFiles(directory=STATIC / "estudio", html=True), name="estudio")
    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    app.mount("/", mcp_app)  # expõe /mcp (Streamable HTTP)
    return app
