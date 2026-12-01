"""Projetos de clipe (música + capa → lyric video, vertical, Shorts, MP3, LRC/SRT e textos).

Cada projeto vive em DATA_DIR/clips/<id>/ (clip.json + entradas + saídas). Os trabalhos pesados
(sincronizar com IA e renderizar) rodam numa fila em segundo plano, um por vez, no processo que
recebeu o pedido (o `serve`, quando o acesso é remoto pelo /mcp).
"""

from __future__ import annotations

import base64
import ipaddress
import json
import queue
import re
import secrets
import shutil
import socket
import threading
import time
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlparse

import httpx

from ..config import env
from . import lyrics as L
from . import render as R

VIDEO_KINDS = ("youtube", "vertical", "shorts")
ALL_OUTPUTS = ("youtube", "vertical", "shorts", "mp3", "lrc", "srt")
ACTIVE = ("queued", "syncing", "rendering")
FILE_LABEL = {"youtube": "YouTube.mp4", "vertical": "vertical.mp4", "shorts": "Shorts.mp4", "mp3": "mp3", "lrc": "lrc", "srt": "srt"}

_lock = threading.RLock()
_queue: "queue.Queue[tuple[str, dict]]" = queue.Queue()
_worker: threading.Thread | None = None


# ------------------------------------------------------------------ armazenamento

def clips_dir() -> Path:
    d = env().data_dir / "clips"
    d.mkdir(parents=True, exist_ok=True)
    return d


def _dir(clip_id: str) -> Path:
    if not re.fullmatch(r"c[0-9a-f]{10}", clip_id or ""):
        raise ValueError("clip_id inválido")
    return clips_dir() / clip_id


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def load(clip_id: str) -> dict:
    p = _dir(clip_id) / "clip.json"
    if not p.exists():
        raise ValueError(f"Clipe {clip_id} não encontrado")
    with _lock:
        return json.loads(p.read_text(encoding="utf-8"))


def save(clip: dict) -> dict:
    clip["updated_at"] = _now()
    p = _dir(clip["id"]) / "clip.json"
    with _lock:
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(clip, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(p)
    return clip


def update(clip_id: str, **fields) -> dict:
    with _lock:
        clip = load(clip_id)
        clip.update(fields)
        return save(clip)


def _slug(text: str) -> str:
    base = unicodedata.normalize("NFKD", text or "clipe").encode("ascii", "ignore").decode()
    return re.sub(r"[^a-zA-Z0-9]+", "-", base).strip("-").lower()[:60] or "clipe"


def download_url(clip_id: str, name: str) -> str:
    url = f"{env().base_url()}/clips/{clip_id}/files/{quote(name)}"
    if env().dashboard_token:
        url += f"?token={quote(env().dashboard_token)}"
    return url


def file_path(clip_id: str, name: str) -> Path:
    if "/" in name or "\\" in name or name.startswith("."):
        raise ValueError("nome de arquivo inválido")
    p = _dir(clip_id) / "out" / name
    if not p.exists():
        raise ValueError("arquivo não encontrado")
    return p


# ------------------------------------------------------------------ envios (arquivos grandes)
# O /mcp recusa corpos acima de 4 MiB; música maior chega por POST /clips/uploads ou em pedaços (clip_upload).

def _uploads_dir() -> Path:
    d = clips_dir() / "_uploads"
    d.mkdir(exist_ok=True)
    return d


def _upload_paths(upload_id: str) -> tuple[Path, Path]:
    if not re.fullmatch(r"u[0-9a-f]{12}", upload_id or ""):
        raise ValueError("upload_id inválido")
    return _uploads_dir() / f"{upload_id}.bin", _uploads_dir() / f"{upload_id}.json"


def _cleanup_uploads(max_age_h: float = 24) -> None:
    cutoff = time.time() - max_age_h * 3600
    for p in _uploads_dir().glob("u*"):
        if p.stat().st_mtime < cutoff:
            p.unlink(missing_ok=True)


def upload_chunk(data: bytes, *, upload_id: str | None = None, offset: int = 0, filename: str | None = None) -> dict:
    """Acrescenta um pedaço a um envio (cria um novo se upload_id for omitido). `offset` = bytes já enviados."""
    limit = env().clips_max_input_mb * 1024 * 1024
    with _lock:
        if not upload_id:
            _cleanup_uploads()
            upload_id = "u" + secrets.token_hex(6)
            if offset:
                raise ValueError("um envio novo começa no offset 0")
        bin_path, meta_path = _upload_paths(upload_id)
        if offset and not bin_path.exists():
            raise ValueError("envio não encontrado (expirou?)")
        size = bin_path.stat().st_size if bin_path.exists() else 0
        if offset != size:
            raise ValueError(f"offset {offset} não confere: o servidor já tem {size} bytes deste envio")
        if size + len(data) > limit:
            raise ValueError(f"arquivo maior que {env().clips_max_input_mb} MB")
        with bin_path.open("ab") as f:
            f.write(data)
        meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
        if filename:
            meta["filename"] = filename
        meta_path.write_text(json.dumps(meta))
        return {"upload_id": upload_id, "bytes": size + len(data), "filename": meta.get("filename")}


def upload_stream(chunks, filename: str | None = None) -> dict:
    """Envio de uma vez (HTTP): grava o corpo em disco aos pedaços."""
    res = None
    for chunk in chunks:
        if chunk:
            res = upload_chunk(chunk, upload_id=res and res["upload_id"], offset=res["bytes"] if res else 0, filename=filename)
    if not res:
        raise ValueError("corpo vazio")
    return res


def _take_upload(upload_id: str, dest_dir: Path, stem: str, default_ext: str) -> Path:
    bin_path, meta_path = _upload_paths(upload_id)
    if not bin_path.exists():
        raise ValueError(f"envio {upload_id} não encontrado (expira em 24 h)")
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    dest = dest_dir / f"{stem}{_ext(meta.get('filename'), None, default_ext)}"
    shutil.move(str(bin_path), dest)
    meta_path.unlink(missing_ok=True)
    return dest


# ------------------------------------------------------------------ entradas (URL ou base64)

def _check_public_url(url: str) -> None:
    u = urlparse(url)
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ValueError("use uma URL http(s)")
    if env().clips_allow_private_urls:
        return
    for info in socket.getaddrinfo(u.hostname, u.port or (443 if u.scheme == "https" else 80)):
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ValueError("URL aponta para um endereço interno; envie o arquivo em base64 "
                             "(ou ative CLIPS_ALLOW_PRIVATE_URLS no servidor)")


def _fetch(url: str, dest: Path) -> Path:
    _check_public_url(url)
    limit = env().clips_max_input_mb * 1024 * 1024
    size = 0
    with httpx.stream("GET", url, follow_redirects=True, timeout=60) as r:
        r.raise_for_status()
        # a URL final (após redirecionamentos) também precisa ser pública
        _check_public_url(str(r.url))
        with dest.open("wb") as f:
            for chunk in r.iter_bytes():
                size += len(chunk)
                if size > limit:
                    raise ValueError(f"arquivo maior que {env().clips_max_input_mb} MB")
                f.write(chunk)
    return dest


def _ext(name: str | None, url: str | None, default: str) -> str:
    src = name or (urlparse(url).path if url else "")
    m = re.search(r"\.([a-zA-Z0-9]{2,5})$", src or "")
    return f".{m.group(1).lower()}" if m else default


def _take_input(dest_dir: Path, stem: str, url: str | None, b64: str | None, filename: str | None, default_ext: str,
                upload_id: str | None = None) -> Path | None:
    if upload_id:
        return _take_upload(upload_id, dest_dir, stem, default_ext)
    if not url and not b64:
        return None
    dest = dest_dir / f"{stem}{_ext(filename, url, default_ext)}"
    if b64:
        if "," in b64[:100] and b64.lstrip().startswith("data:"):
            b64 = b64.split(",", 1)[1]
        data = base64.b64decode(b64, validate=False)
        if len(data) > env().clips_max_input_mb * 1024 * 1024:
            raise ValueError(f"arquivo maior que {env().clips_max_input_mb} MB")
        dest.write_bytes(data)
        return dest
    return _fetch(url, dest)


# ------------------------------------------------------------------ criação e ajustes

def create(*, audio_url=None, audio_base64=None, audio_filename=None, audio_upload_id=None, cover_url=None,
           cover_base64=None, cover_filename=None, cover_upload_id=None, title=None, artist=None, lyrics=None, language="pt", outputs=None,
           meta=None, options=None, shorts_start=None, shorts_end=None) -> dict:
    if not (audio_url or audio_base64 or audio_upload_id):
        raise ValueError("envie a música em audio_url, audio_upload_id ou audio_base64")
    outs = [o for o in (outputs or ALL_OUTPUTS) if o in ALL_OUTPUTS] or list(ALL_OUTPUTS)
    clip_id = "c" + secrets.token_hex(5)
    d = clips_dir() / clip_id
    (d / "in").mkdir(parents=True)
    (d / "out").mkdir()
    try:
        audio = _take_input(d / "in", "audio", audio_url, audio_base64, audio_filename, ".mp3", audio_upload_id)
        info = R.probe(audio)
        if not info["has_audio"] or info["duration"] <= 1:
            raise ValueError("o arquivo de música não tem áudio válido")
        if info["duration"] > env().clips_max_minutes * 60:
            raise ValueError(f"música passa de {env().clips_max_minutes} minutos")
        cover_src = _take_input(d / "in", "cover_src", cover_url, cover_base64, cover_filename, ".jpg", cover_upload_id)
        if not cover_src:
            if not info["has_cover"]:
                raise ValueError("envie a capa em cover_url ou cover_base64 (a música não tem capa embutida)")
            cover_src = R.extract_cover(audio, d / "in" / "cover_src.png")
        cw, ch = R.normalize_cover(cover_src, d / "in" / "cover.png")
    except Exception:
        shutil.rmtree(d, ignore_errors=True)
        raise
    m = {"title": title or info["title"] or "Sem título", "artist": artist or info["artist"] or "", **(meta or {})}
    clip = {
        "id": clip_id, "created_at": _now(), "status": "queued", "stage": "Na fila", "error": None,
        "audio": audio.name, "cover_size": [cw, ch], "duration": round(info["duration"], 3),
        "language": language, "meta": m, "lyrics": (lyrics if lyrics is not None else info["lyrics"]) or "",
        "lines": None, "heard": None, "stats": None,
        "cut": ({"start": float(shorts_start), "end": float(shorts_end)} if shorts_start is not None and shorts_end is not None else None),
        "cut_auto": not (shorts_start is not None and shorts_end is not None),
        "options": {"zoom": True, "show_title": True, "color": "#e8302a", "lyric_y": 0.54, **(options or {})},
        "requested": outs, "outputs": {},
    }
    save(clip)
    enqueue(clip_id, {"sync": True, "outputs": outs})
    return clip


def adjust(clip_id: str, *, line_starts=None, shift_all=None, lyrics=None, shorts_start=None, shorts_end=None,
           options=None, meta=None, rerender=None) -> dict:
    with _lock:
        clip = load(clip_id)
        if clip["status"] in ACTIVE:
            raise ValueError("o clipe ainda está sendo processado; espere terminar (clip_status)")
        resync = False
        if lyrics is not None and lyrics != clip["lyrics"]:
            clip["lyrics"] = lyrics
            lines, _ = L.parse_lyrics(lyrics)
            if clip.get("heard") and lines:
                r = L.align_lyrics(lines, clip["heard"])
                clip["lines"], clip["stats"] = r["lines"], {**(clip.get("stats") or {}), "matched": r["matched"], "total": r["total"]}
            else:
                resync = True
        if clip.get("lines"):
            for item in line_starts or []:
                i = int(item["index"])
                if not 0 <= i < len(clip["lines"]):
                    raise ValueError(f"índice de verso inválido: {i}")
                L.shift_line(clip["lines"][i], float(item["start"]) - clip["lines"][i]["s"])
            if shift_all:
                for l in clip["lines"]:
                    L.shift_line(l, float(shift_all))
            L.fix_order(clip["lines"])
        if shorts_start is not None or shorts_end is not None:
            cut = clip.get("cut") or {"start": 0.0, "end": min(clip["duration"], 58.0)}
            cut = {"start": float(shorts_start if shorts_start is not None else cut["start"]),
                   "end": float(shorts_end if shorts_end is not None else cut["end"])}
            if cut["end"] - cut["start"] < 3:
                raise ValueError("o corte do Shorts precisa ter pelo menos 3 segundos")
            clip["cut"], clip["cut_auto"] = cut, False
        if options:
            clip["options"].update({k: v for k, v in options.items() if v is not None})
        if meta:
            clip["meta"].update({k: v for k, v in meta.items() if v is not None})
        outs = [o for o in (rerender if rerender is not None else clip["requested"]) if o in ALL_OUTPUTS]
        clip["status"], clip["stage"], clip["error"] = "queued", "Na fila", None
        save(clip)
    enqueue(clip_id, {"sync": resync, "outputs": outs})
    return clip


def retry(clip_id: str) -> dict:
    clip = load(clip_id)
    if clip["status"] in ACTIVE:
        raise ValueError("o clipe já está na fila ou processando")
    clip = update(clip_id, status="queued", stage="Na fila", error=None)
    enqueue(clip_id, {"sync": not clip.get("lines"), "outputs": clip["requested"]})
    return clip


def delete(clip_id: str) -> None:
    clip = load(clip_id)
    if clip["status"] in ("syncing", "rendering"):
        raise ValueError("o clipe está sendo processado agora; tente de novo quando terminar")
    shutil.rmtree(_dir(clip_id), ignore_errors=True)


def list_clips(limit: int = 20) -> list[dict]:
    out = []
    for p in sorted(clips_dir().glob("c*/clip.json"), key=lambda p: p.stat().st_mtime, reverse=True)[:limit]:
        try:
            c = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        out.append({"clip_id": c["id"], "title": c["meta"].get("title"), "status": c["status"], "stage": c.get("stage"),
                    "created_at": c["created_at"], "updated_at": c.get("updated_at")})
    return out


# ------------------------------------------------------------------ visões para o MCP / API

def status_view(clip: dict) -> dict:
    outs = {}
    for k in clip["requested"]:
        o = clip["outputs"].get(k) or {"status": "pending"}
        v = {"status": o["status"]}
        if o.get("progress") is not None and o["status"] == "rendering":
            v["progress"] = round(o["progress"], 3)
        if o.get("file"):
            v.update(file=o["file"], size_mb=round(o.get("size", 0) / 1048576, 2), download_url=download_url(clip["id"], o["file"]))
        if o.get("error"):
            v["error"] = o["error"]
        outs[k] = v
    return {
        "clip_id": clip["id"], "title": clip["meta"].get("title"), "status": clip["status"], "stage": clip.get("stage"),
        "error": clip.get("error"), "duration_s": clip["duration"], "sync": clip.get("stats"),
        "shorts_cut": clip.get("cut") and {"start": clip["cut"]["start"], "end": clip["cut"]["end"],
                                           "start_clock": L.fmt_clock(clip["cut"]["start"], True), "end_clock": L.fmt_clock(clip["cut"]["end"], True)},
        "options": clip["options"], "outputs": outs, "updated_at": clip.get("updated_at"),
    }


def timing_view(clip: dict) -> list[dict]:
    lines, sections = clip.get("lines") or [], L.parse_lyrics(clip["lyrics"])[1]
    out = []
    for i, l in enumerate(lines):
        ok = sum(1 for w in l["words"] if w.get("ok"))
        out.append({"index": i, "start": l["s"], "start_clock": L.fmt_clock(l["s"], True), "end": l["e"], "text": l["text"],
                    "section": sections[l["section"]]["name"] if l.get("section") is not None and l["section"] < len(sections) else "",
                    "recognized_words": f"{ok}/{len(l['words'])}"})
    return out


def texts_view(clip: dict) -> dict:
    lines = clip.get("lines") or L.parse_lyrics(clip["lyrics"])[0]
    sections = L.parse_lyrics(clip["lyrics"])[1]
    chapters = L.build_chapters(clip["lines"], sections, clip["duration"]) if clip.get("lines") else []
    return L.build_texts(clip["meta"], lines, sections, chapters, clip.get("cut") if clip.get("lines") else None)


# ------------------------------------------------------------------ fila de trabalho

def enqueue(clip_id: str, job: dict) -> None:
    global _worker
    _queue.put((clip_id, job))
    with _lock:
        if _worker is None or not _worker.is_alive():
            _worker = threading.Thread(target=_work, name="clips-worker", daemon=True)
            _worker.start()


def recover_interrupted() -> int:
    """Na partida do servidor: trabalhos que estavam rodando quando ele caiu ficam como 'interrupted'."""
    n = 0
    for p in clips_dir().glob("c*/clip.json"):
        try:
            c = json.loads(p.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if c.get("status") in ACTIVE:
            c.update(status="interrupted", stage="Interrompido (o servidor reiniciou). Use clip_retry.")
            save(c)
            n += 1
    return n


def _work() -> None:
    while True:
        try:
            clip_id, job = _queue.get(timeout=300)
        except queue.Empty:
            return
        try:
            _process(clip_id, job)
        except Exception as e:  # noqa: BLE001 - o erro fica registrado no clipe
            try:
                update(clip_id, status="failed", stage="Falhou", error=str(e)[-800:])
            except ValueError:
                pass
        finally:
            _queue.task_done()


def _process(clip_id: str, job: dict) -> None:
    d = _dir(clip_id)
    clip = load(clip_id)
    audio = d / "in" / clip["audio"]
    if job.get("sync") or not clip.get("lines"):
        from . import asr  # import tardio: faster-whisper é pesado

        update(clip_id, status="syncing", stage="Carregando a IA (Whisper)")
        lines, _ = L.parse_lyrics(clip["lyrics"])
        pcm = asr.load_audio_16k(str(audio))
        lang = None if clip["language"] in ("auto", "", None) else clip["language"]
        res = asr.listen(pcm, lines, lang, progress=lambda m: update(clip_id, stage=m))
        with _lock:
            clip = load(clip_id)
            if not lines:
                # sem letra: os versos vêm do próprio Whisper
                lines = asr.lines_from_heard(res["heard"])
                clip["lyrics"] = "\n".join(l["text"] for l in lines)
                source = "transcrição (sem letra fornecida)"
            else:
                source = "letra fornecida"
            r = L.align_lyrics(lines, res["heard"])
            clip.update(heard=res["heard"], lines=r["lines"],
                        stats={"matched": r["matched"], "total": r["total"], "relistened": res["fixed"], "lyrics_source": source})
            save(clip)
    clip = load(clip_id)
    lines, sections = clip["lines"], L.parse_lyrics(clip["lyrics"])[1]
    if clip.get("cut_auto", True) or not clip.get("cut"):
        clip = update(clip_id, cut=L.suggest_cut(lines, sections, clip["duration"]), cut_auto=True)
    timeline = L.build_timeline(lines)
    title, artist = clip["meta"].get("title", ""), clip["meta"].get("artist", "")
    base = _slug(title)
    order = [k for k in ("lrc", "srt", "mp3", "shorts", "vertical", "youtube") if k in job["outputs"]]
    update(clip_id, status="rendering", stage="Gerando arquivos")
    for kind in order:
        name = f"{base}.{kind}" if kind in ("lrc", "srt", "mp3") else f"{base}-{kind}.mp4"
        out = d / "out" / name
        _set_output(clip_id, kind, status="rendering", progress=0.0, error=None)
        try:
            if kind == "lrc":
                out.write_text(L.to_lrc(lines, title, artist), encoding="utf-8")
            elif kind == "srt":
                out.write_text(L.to_srt(timeline), encoding="utf-8")
            elif kind == "mp3":
                jpg = R.square_cover(d / "in" / "cover.png", d / "in" / "cover_square.jpg")
                R.mp3_with_cover(audio, jpg, out, title, artist, clip["lyrics"])
            else:
                t0, t1 = (clip["cut"]["start"], clip["cut"]["end"]) if kind == "shorts" else (0.0, clip["duration"])
                labels = {"shorts": "Shorts", "vertical": "vídeo vertical", "youtube": "vídeo do YouTube"}
                update(clip_id, stage=f"Renderizando {labels[kind]}")
                last = [0.0]

                def prog(f: float, kind=kind) -> None:
                    if f - last[0] >= 0.05 or f >= 1:
                        last[0] = f
                        _set_output(clip_id, kind, progress=f)
                R.render_video(kind, audio, d / "in" / "cover.png", tuple(clip["cover_size"]), timeline, out,
                               d / "work", title, t0, t1, clip["options"], progress=prog)
            _set_output(clip_id, kind, status="done", progress=1.0, file=name, size=out.stat().st_size)
        except Exception as e:  # noqa: BLE001
            _set_output(clip_id, kind, status="failed", error=str(e)[-500:])
    clip = load(clip_id)
    failed = [k for k in order if clip["outputs"].get(k, {}).get("status") == "failed"]
    update(clip_id, status="failed" if failed and len(failed) == len(order) else "done",
           stage=f"Pronto{' (com falhas em: ' + ', '.join(failed) + ')' if failed else ''}",
           error=None if not failed else f"falhou: {', '.join(failed)}")
    shutil.rmtree(d / "work", ignore_errors=True)


def _set_output(clip_id: str, kind: str, **fields) -> None:
    with _lock:
        clip = load(clip_id)
        clip["outputs"][kind] = {**clip["outputs"].get(kind, {}), **fields}
        save(clip)


def wait(clip_id: str, timeout: float = 30.0) -> dict:
    """Espera até `timeout` segundos o clipe sair da fila/processamento (útil em testes e scripts)."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        c = load(clip_id)
        if c["status"] not in ACTIVE:
            return c
        time.sleep(0.5)
    return load(clip_id)
