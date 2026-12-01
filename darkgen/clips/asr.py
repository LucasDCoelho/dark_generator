"""Transcrição com tempo por palavra (faster-whisper) e segunda passada nos trechos que a IA perdeu."""

from __future__ import annotations

import subprocess
import threading
from typing import Callable

import numpy as np

from ..config import env
from . import lyrics as L

SR = 16000
_model = None
_model_name = ""
_lock = threading.Lock()


def load_audio_16k(path: str) -> np.ndarray:
    """Decodifica qualquer áudio para mono 16 kHz float32 com o ffmpeg (sem depender do PyAV)."""
    proc = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "s16le", "-ac", "1", "-ar", str(SR), "-"],
                          capture_output=True)
    if proc.returncode != 0:
        raise RuntimeError(f"não consegui ler o áudio: {proc.stderr.decode(errors='ignore')[-500:]}")
    return np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32) / 32768.0


def _get_model():
    global _model, _model_name
    name = env().whisper_model
    if _model is None or _model_name != name:
        try:
            from faster_whisper import WhisperModel
        except ImportError as e:  # pragma: no cover - depende da instalação
            raise RuntimeError("faster-whisper não está instalado (pip install -r requirements.txt)") from e
        _model = WhisperModel(name, device=env().whisper_device, compute_type=env().whisper_compute_type)
        _model_name = name
    return _model


def transcribe(audio: np.ndarray, language: str | None, offset: float = 0.0) -> list[dict]:
    """Palavras ouvidas: [{w, s, e}] em segundos (somando `offset`)."""
    with _lock:  # um modelo, uma transcrição por vez
        model = _get_model()
        segments, _ = model.transcribe(audio, language=language or None, word_timestamps=True, beam_size=5,
                                       condition_on_previous_text=False, vad_filter=False)
        words = []
        for seg in segments:
            for w in seg.words or []:
                words.append({"w": w.word.strip(), "s": round(offset + w.start, 3), "e": round(offset + w.end, 3)})
        return words


def listen(audio: np.ndarray, lines: list[dict], language: str | None,
           progress: Callable[[str], None] = lambda _m: None) -> dict:
    """Ouve a música inteira e, se versos inteiros ficaram sem nenhuma palavra reconhecida
    (ex.: depois de uma intro instrumental longa), ouve esses trechos de novo em janelas curtas."""
    duration = len(audio) / SR
    progress("Ouvindo a música")
    heard = transcribe(audio, language)
    fixed = 0
    if lines:
        gaps = L.unheard_windows(L.align_lyrics(lines, heard)["lines"], duration)
        for n, g in enumerate(gaps):
            progress(f"Ouvindo de novo o trecho {n + 1} de {len(gaps)} ({L.fmt_clock(g['from'])}–{L.fmt_clock(g['to'])})")
            results = []
            for s, e in L.sub_windows(g["from"], g["to"]):
                results.append(((s, e), transcribe(audio[int(s * SR):int(e * SR)], language, offset=s)))
            candidate = sorted([w for w in heard if w["s"] < g["from"] or w["s"] >= g["to"]] + L.merge_window_words(results),
                               key=lambda w: w["s"])
            if L.align_lyrics(lines, candidate)["matched"] > L.align_lyrics(lines, heard)["matched"]:
                heard, fixed = candidate, fixed + 1
    return {"heard": heard, "fixed": fixed, "duration": duration}


def lines_from_heard(heard: list[dict], max_gap: float = 1.2, max_words: int = 9) -> list[dict]:
    """Sem letra fornecida: monta versos a partir do que foi ouvido (pausas e tamanho)."""
    lines, cur = [], []
    for w in heard:
        if cur and (w["s"] - cur[-1]["e"] > max_gap or len(cur) >= max_words or cur[-1]["w"].endswith((".", "!", "?"))):
            lines.append(cur)
            cur = []
        cur.append(w)
    if cur:
        lines.append(cur)
    return [{"text": " ".join(w["w"] for w in ws), "section": 0} for ws in lines]
