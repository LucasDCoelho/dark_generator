"""Clipes de música pelo MCP: letra/alinhamento (porte do estúdio), envios, segurança das URLs e render real curto."""

from __future__ import annotations

import base64
import json
import shutil
import subprocess

import pytest

from darkgen.clips import lyrics as L

LYRICS = """[Intro]
[Verse 1]
Olha bem pra mim, vê se aprende a enxergar
Eu não vim aqui pra ser só mais uma a tentar
[Chorus]
EU NÃO VOU DESISTIR, NÃO VOU ME ENTREGAR!
Olha pra mim! (Olha pra mim!)
[Bridge]
Nove sombras descem sob o céu carmesim...
[Final Chorus]
Eu sobrevivi até o fim!"""
STARTS = [12, 18, 64, 78, 80, 182, 228]


def fake_heard(lines, starts, typos=None, skip=()):
    typos = typos or {}
    out = []
    for i, l in enumerate(lines):
        for k, w in enumerate(l["text"].split()):
            if w in skip:
                continue
            out.append({"w": typos.get(w, w), "s": starts[i] + k * 0.4, "e": starts[i] + k * 0.4 + 0.35})
    return out


@pytest.fixture(autouse=True)
def isolated_data(tmp_path, monkeypatch):
    monkeypatch.setenv("DATA_DIR", str(tmp_path))
    monkeypatch.delenv("DASHBOARD_TOKEN", raising=False)
    from darkgen import config

    config.env.cache_clear()
    yield
    config.env.cache_clear()


# ---------------------------------------------------------------- letra e alinhamento

def test_parse_lyrics_sections_and_echo():
    lines, sections = L.parse_lyrics(LYRICS)
    assert [s["name"] for s in sections] == ["Intro", "Verso 1", "Refrão", "Ponte", "Refrão final"]
    assert len(lines) == 7
    assert lines[3]["text"] == "Olha pra mim!" and lines[4]["text"] == "(Olha pra mim!)"


def test_align_handles_typos_and_missing_words():
    lines, _ = L.parse_lyrics(LYRICS)
    heard = fake_heard(lines, STARTS, {"enxergar": "enxergá", "tentar": "tenta", "carmesim": "carmesin"}, skip={"sombras"})
    r = L.align_lyrics(lines, heard)
    assert r["matched"] >= r["total"] - 2
    for l, s in zip(r["lines"], STARTS):
        assert abs(l["s"] - s) < 0.05
    sombras = next(w for w in r["lines"][5]["words"] if w["w"] == "sombras")
    assert not sombras["ok"] and 182 < sombras["s"] < 183.5


def test_unheard_windows_find_missing_verses():
    lines, _ = L.parse_lyrics(LYRICS)
    r = L.align_lyrics(lines, [h for h in fake_heard(lines, STARTS) if h["s"] >= 60])
    gaps = L.unheard_windows(r["lines"], 260)
    assert len(gaps) == 1 and gaps[0]["lines"] == [0, 1] and gaps[0]["from"] == 0
    wins = L.sub_windows(0, 30)
    assert wins[0][0] == 0 and wins[-1][1] == 30
    merged = L.merge_window_words([((0, 12), [{"w": "a", "s": 3}, {"w": "b", "s": 10}]),
                                   ((9, 21), [{"w": "b", "s": 10.05}, {"w": "c", "s": 15}])])
    assert [w["w"] for w in merged] == ["a", "b", "c"]


def test_chapters_cut_texts_lrc_srt():
    lines, sections = L.parse_lyrics(LYRICS)
    synced = L.align_lyrics(lines, fake_heard(lines, STARTS))["lines"]
    ch = L.build_chapters(synced, sections, 260)
    assert ch[0]["t"] == 0 and ch[-1]["name"] == "Outro"
    assert all(b["t"] - a["t"] >= 10 for a, b in zip(ch, ch[1:]))
    cut = L.suggest_cut(synced, sections, 260)
    assert 180 < cut["start"] < 182 and cut["end"] - cut["start"] <= 62
    tx = L.build_texts({"title": "Cicatriz Vermelha", "theme": "Tema", "hashtags": "Um, Dois"}, synced, sections, ch, cut)
    assert len(tx["youtube"]["title"]) <= 100 and "0:00 Intro" in tx["youtube"]["description"]
    assert "Olha pra mim! (Olha pra mim!)" in tx["youtube"]["description"]
    assert tx["shorts"]["title"].startswith("Nove sombras descem sob o céu carmesim…")
    assert "[Ponte]" in tx["shorts"]["description"] and "Verso 1" not in tx["shorts"]["description"]
    assert "[00:12.00]Olha bem" in L.to_lrc(synced)
    assert L.to_srt(L.build_timeline(synced)).startswith("1\n00:00:11,700 --> ")


# ---------------------------------------------------------------- envios e segurança

def test_upload_chunks_with_offsets():
    from darkgen.clips import service

    a = service.upload_chunk(b"abc", filename="musica.mp3")
    b = service.upload_chunk(b"def", upload_id=a["upload_id"], offset=3)
    assert b["bytes"] == 6
    with pytest.raises(ValueError, match="offset"):
        service.upload_chunk(b"x", upload_id=a["upload_id"], offset=3)
    with pytest.raises(ValueError):
        service.upload_chunk(b"x", upload_id="../../etc")


@pytest.mark.parametrize("url", ["http://127.0.0.1/a.mp3", "http://10.0.0.5/a.mp3", "file:///etc/passwd", "http://169.254.169.254/x"])
def test_internal_urls_are_refused(url):
    from darkgen.clips import service

    with pytest.raises(ValueError):
        service._check_public_url(url)


def test_clip_ids_and_file_names_are_validated():
    from darkgen.clips import service

    for bad in ("../x", "c123", "cZZZZZZZZZZ"):
        with pytest.raises(ValueError):
            service.load(bad)
    with pytest.raises(ValueError):
        service.file_path("c0123456789", "../clip.json")


# ---------------------------------------------------------------- render real (IA simulada)

needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg ausente")


@needs_ffmpeg
def test_create_clip_end_to_end_with_fake_asr(tmp_path, monkeypatch):
    from darkgen.clips import asr, service

    song = tmp_path / "song.mp3"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=12", "-ac", "2",
                    "-metadata", "title=Teste", "-metadata", "artist=Eu", str(song)], check=True)
    cover = tmp_path / "cover.png"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=0x3355aa:s=400x600", "-frames:v", "1", str(cover)], check=True)
    lyrics = "[Verse]\num dois três\n[Chorus]\nquatro cinco seis"
    lines, _ = L.parse_lyrics(lyrics)

    def fake_listen(audio, lines_in, language, progress=lambda m: None):
        return {"heard": fake_heard(lines_in, [1.0, 5.0]), "fixed": 0, "duration": len(audio) / asr.SR}

    monkeypatch.setattr(asr, "listen", fake_listen)
    clip = service.create(audio_base64=base64.b64encode(song.read_bytes()).decode(), audio_filename="song.mp3",
                          cover_base64=base64.b64encode(cover.read_bytes()).decode(), cover_filename="cover.png",
                          lyrics=lyrics, outputs=["shorts", "mp3", "lrc", "srt"], shorts_start=0.5, shorts_end=6.5,
                          meta={"theme": "Tema"})
    assert clip["meta"]["title"] == "Teste" and clip["meta"]["artist"] == "Eu"
    done = service.wait(clip["id"], timeout=180)
    assert done["status"] == "done", done
    view = service.status_view(done)
    assert {k: v["status"] for k, v in view["outputs"].items()} == {"shorts": "done", "mp3": "done", "lrc": "done", "srt": "done"}
    assert view["outputs"]["shorts"]["download_url"].startswith("http://localhost:8000/clips/")
    mp4 = service.file_path(clip["id"], view["outputs"]["shorts"]["file"])
    info = json.loads(subprocess.run(["ffprobe", "-v", "error", "-print_format", "json", "-show_streams", "-show_format", str(mp4)],
                                     capture_output=True, text=True).stdout)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    assert (v["width"], v["height"]) == (1080, 1920) and abs(float(info["format"]["duration"]) - 6.0) < 0.3
    assert "[00:01.00]um dois três" in service.file_path(clip["id"], view["outputs"]["lrc"]["file"]).read_text()
    assert [t["start"] for t in service.timing_view(done)] == [1.0, 5.0]
    # ajuste: desloca tudo e refaz só a letra
    service.adjust(clip["id"], shift_all=-0.5, rerender=["lrc"])
    service.wait(clip["id"], timeout=30)
    assert "[00:00.50]um dois três" in service.file_path(clip["id"], view["outputs"]["lrc"]["file"]).read_text()
    service.delete(clip["id"])
    assert all(c["clip_id"] != clip["id"] for c in service.list_clips())
