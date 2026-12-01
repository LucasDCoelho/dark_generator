"""Render dos clipes com ffmpeg: capa com zoom lento, fundo desfocado, letra karaokê (ASS) e título.

Mesmo visual do estúdio no navegador (estudio/src/lib/render.js), feito no servidor.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Callable

from ..config import env

FPS = 30
LAYOUTS = {"youtube": (1920, 1080), "vertical": (1080, 1920), "shorts": (1080, 1920)}


def _run(args: list[str], cwd: Path | None = None) -> None:
    proc = subprocess.run(args, cwd=cwd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"ffmpeg falhou: {proc.stderr[-1500:]}")


def probe(path: str | Path) -> dict:
    """Duração, tags (título, artista, letra) e se o arquivo traz capa embutida."""
    proc = subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)],
                          capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"arquivo inválido: {proc.stderr[-300:]}")
    info = json.loads(proc.stdout)
    tags = {k.lower(): v for k, v in (info.get("format", {}).get("tags") or {}).items()}
    lyrics = next((v for k, v in tags.items() if k.startswith("lyrics") or k in ("unsyncedlyrics", "uslt")), "")
    streams = info.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    return {
        "duration": float(info.get("format", {}).get("duration") or 0),
        "title": tags.get("title", ""), "artist": tags.get("artist", ""), "lyrics": lyrics.replace("\r\n", "\n"),
        "has_audio": any(s.get("codec_type") == "audio" for s in streams),
        "has_cover": bool(video and (video.get("disposition") or {}).get("attached_pic")),
        "width": (video or {}).get("width"), "height": (video or {}).get("height"),
    }


def extract_cover(audio: Path, out: Path) -> Path:
    _run(["ffmpeg", "-y", "-v", "error", "-i", str(audio), "-an", "-frames:v", "1", str(out)])
    return out


def normalize_cover(src: Path, out: Path, max_side: int = 2400) -> tuple[int, int]:
    """Converte a capa para PNG (no máximo 2400 px no lado maior) e devolve (largura, altura)."""
    _run(["ffmpeg", "-y", "-v", "error", "-i", str(src), "-frames:v", "1",
          "-vf", f"scale='min({max_side},iw)':'min({max_side},ih)':force_original_aspect_ratio=decrease", str(out)])
    p = probe(out)
    return int(p["width"]), int(p["height"])


def _even(x: float) -> int:
    return max(2, int(round(x / 2)) * 2)


def geometry(kind: str, cw: int, ch: int, lyric_y: float = 0.54) -> dict:
    W, H = LAYOUTS[kind]
    ar = cw / ch
    if kind == "youtube":
        bw, bh = 1080 * ar, 1080
        if bw > 960:
            bw, bh = 960, 960 / ar
        bw, bh = _even(bw), _even(bh)
        x, y = max(60, (965 - bw) // 2), (1080 - bh) // 2
        left, right = x + bw + 60, W - 80
        cx = (left + right) // 2
        return {"W": W, "H": H, "box": (x, y, bw, bh), "cur": (cx, 540, 66), "next": (cx, 700, 44),
                "title": (cx, 165, 76), "ml": left, "mr": W - right, "title_max": right - left}
    bw, bh = 1080, 1080 / ar
    if bh > 1620:
        bw, bh = 1620 * ar, 1620
    bw, bh = _even(bw), _even(bh)
    x, y = (1080 - bw) // 2, max(0, int((1920 - bh) / 2 - 60))
    return {"W": W, "H": H, "box": (x, y, bw, bh), "cur": (540, int(lyric_y * H), 70), "next": None,
            "title": (540, min(y + bh + 82, H - 128), 82), "ml": 70, "mr": 70, "title_max": 1000}


def _ass_color(hex_color: str) -> str:
    h = (hex_color or "#e8302a").lstrip("#")
    if len(h) != 6:
        h = "e8302a"
    return f"&H00{h[4:6]}{h[2:4]}{h[0:2]}".upper()


def _ts(t: float) -> str:
    t = max(0.0, t)
    return f"{int(t // 3600)}:{int(t % 3600 // 60):02d}:{t % 60:05.2f}"


def _esc(text: str) -> str:
    return text.replace("\\", "\\\\").replace("{", "(").replace("}", ")").replace("\n", " ")


def build_ass(timeline: list[dict], geo: dict, t0: float, t1: float, title: str, show_title: bool, color: str) -> str:
    font, weight = env().clips_font, 900
    red = _ass_color(color)
    W, H = geo["W"], geo["H"]
    cx, cy, size = geo["cur"]
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {W}
PlayResY: {H}
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cur,{font},{size},{red},&H00FFFFFF,&H00000000,&H80000000,{weight},0,0,0,100,100,0,0,1,5,3,5,{geo['ml']},{geo['mr']},0,1
Style: Next,{font},{geo['next'][2] if geo['next'] else 40},&H50FFFFFF,&H50FFFFFF,&H60000000,&H00000000,{weight},0,0,0,100,100,0,0,1,3,0,5,{geo['ml']},{geo['mr']},0,1
Style: Title,{font},{geo['title'][2]},{red},{red},&H00000000,&H00000000,{weight},0,0,0,100,100,2,0,1,5,0,5,10,10,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    ev = []
    if show_title and title:
        tx, ty, tsize = geo["title"]
        # título longo: reduz a fonte para caber (estimativa ~0,62 em da Inter Black em caixa alta)
        est = len(title) * tsize * 0.66
        fs = tsize if est <= geo["title_max"] else max(28, int(tsize * geo["title_max"] / est))
        ev.append(f"Dialogue: 2,{_ts(0)},{_ts(t1 - t0)},Title,,0,0,0,,{{\\an5\\pos({tx},{ty})\\fs{fs}}}{_esc(title.upper())}")
    for e in timeline:
        if e["end"] <= t0 or e["start"] >= t1:
            continue
        line, ws = e["line"], e["line"]["words"]
        a, b = e["start"] - t0, min(e["end"], t1) - t0
        lead = ws[0]["s"] - e["start"]
        if a < 0:
            lead += a
            a = 0
        parts = [f"{{\\k{max(0, round(lead * 100))}}}"]
        for k, w in enumerate(ws):
            d = (ws[k + 1]["s"] if k + 1 < len(ws) else w["e"]) - w["s"]
            parts.append(f"{{\\kf{max(round(d * 100), 1)}}}{_esc(w['w'])}" + (" " if k + 1 < len(ws) else ""))
        ev.append(f"Dialogue: 1,{_ts(a)},{_ts(b)},Cur,,0,0,0,,{{\\fad(180,220)\\pos({cx},{cy})}}{''.join(parts)}")
        if geo["next"] and e["next"] and e["next"]["s"] < t1:
            nx, ny, _ = geo["next"]
            ev.append(f"Dialogue: 0,{_ts(a)},{_ts(b)},Next,,0,0,0,,{{\\fad(180,0)\\pos({nx},{ny})}}{_esc(e['next']['text'])}")
    return head + "\n".join(ev) + "\n"


def render_video(kind: str, audio: Path, cover: Path, cover_size: tuple[int, int], timeline: list[dict], out: Path,
                 workdir: Path, title: str, t0: float, t1: float, opts: dict,
                 progress: Callable[[float], None] = lambda _f: None) -> Path:
    """Gera o MP4 (H.264 + AAC) de um formato: youtube, vertical ou shorts."""
    geo = geometry(kind, *cover_size, lyric_y=float(opts.get("lyric_y", 0.54)))
    W, H = geo["W"], geo["H"]
    x, y, bw, bh = geo["box"]
    workdir.mkdir(parents=True, exist_ok=True)
    bg = workdir / f"bg_{kind}.png"
    _run(["ffmpeg", "-y", "-v", "error", "-i", str(cover), "-vf",
          f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},boxblur=30:2,eq=brightness=-0.18", str(bg)])
    ass = workdir / f"subs_{kind}.ass"
    ass.write_text(build_ass(timeline, geo, t0, t1, title, opts.get("show_title", True), opts.get("color", "#e8302a")), encoding="utf-8")
    dur = t1 - t0
    if opts.get("zoom", True):
        z = f"z='1.06-0.06*cos(2*PI*on/{24 * FPS})':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)*0.7':d=1:fps={FPS}:s={bw}x{bh}"
        fg = f"[1]scale={bw * 2}:{bh * 2}:flags=lanczos,zoompan={z}[c]"
    else:
        fg = f"[1]scale={bw}:{bh}:flags=lanczos[c]"
    graph = f"{fg};[0][c]overlay={x}:{y}:shortest=1,ass={ass.name},format=yuv420p[v]"
    audio_in = ["-ss", f"{t0:.3f}", "-t", f"{dur:.3f}", "-i", str(audio)]
    if kind == "shorts":
        graph += f";[2:a]afade=t=in:d=0.8,afade=t=out:st={max(0.0, dur - 3):.3f}:d=3[a]"
        amap = "[a]"
    else:
        amap = "2:a"
    args = ["ffmpeg", "-y", "-v", "error", "-nostats", "-progress", "pipe:1",
            "-loop", "1", "-framerate", str(FPS), "-i", bg.name, "-loop", "1", "-framerate", str(FPS), "-i", str(cover),
            *audio_in, "-filter_complex", graph, "-map", "[v]", "-map", amap, "-t", f"{dur:.3f}",
            "-c:v", "libx264", "-preset", env().clips_x264_preset, "-crf", "21", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(out)]
    proc = subprocess.Popen(args, cwd=workdir, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    for raw in proc.stdout:  # type: ignore[union-attr]
        if raw.startswith("out_time_us="):
            try:
                progress(min(1.0, int(raw.split("=")[1]) / 1e6 / dur))
            except ValueError:
                pass
    err = proc.stderr.read() if proc.stderr else ""
    if proc.wait() != 0:
        raise RuntimeError(f"ffmpeg falhou: {err[-1500:]}")
    progress(1.0)
    return out


def square_cover(cover: Path, out: Path, size: int = 1400) -> Path:
    """Capa quadrada (imagem inteira sobre fundo desfocado dela mesma) para o MP3."""
    _run(["ffmpeg", "-y", "-v", "error", "-i", str(cover), "-filter_complex",
          f"[0]scale={size}:{size}:force_original_aspect_ratio=increase,crop={size}:{size},boxblur=40:2,eq=brightness=-0.08[bg];"
          f"[0]scale={size}:{size}:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2",
          "-q:v", "2", str(out)])
    return out


def mp3_with_cover(audio: Path, cover_jpg: Path, out: Path, title: str, artist: str, lyrics: str) -> Path:
    """MP3 com a capa nova e a letra embutidas. Se a entrada não for MP3, converte (320 kbps)."""
    is_mp3 = audio.suffix.lower() == ".mp3"
    args = ["ffmpeg", "-y", "-v", "error", "-i", str(audio), "-i", str(cover_jpg), "-map", "0:a", "-map", "1:v",
            *(["-c:a", "copy"] if is_mp3 else ["-c:a", "libmp3lame", "-b:a", "320k"]), "-c:v", "copy",
            "-id3v2_version", "3", "-map_metadata", "-1",
            "-metadata", f"title={title}", "-metadata", f"artist={artist}",
            "-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)", "-disposition:v", "attached_pic"]
    if lyrics:
        args += ["-metadata", f"lyrics-por={lyrics}"]
    _run([*args, str(out)])
    return out
