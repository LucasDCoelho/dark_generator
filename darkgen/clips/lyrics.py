"""Letra, alinhamento com o que o Whisper ouviu, linha do tempo, capítulos, corte do Shorts e textos.

Porte fiel de estudio/src/lib/core.js (o estúdio no navegador): mesmas regras, mesmos resultados.
"""

from __future__ import annotations

import math
import re
import unicodedata

SECTION_PT = {
    "intro": "Intro", "verse": "Verso", "pre-chorus": "Pré-refrão", "pre chorus": "Pré-refrão", "prechorus": "Pré-refrão",
    "chorus": "Refrão", "final chorus": "Refrão final", "post-chorus": "Pós-refrão", "post chorus": "Pós-refrão",
    "refrain": "Refrão", "hook": "Gancho", "bridge": "Ponte", "outro": "Outro", "instrumental": "Instrumental",
    "interlude": "Interlúdio", "solo": "Solo", "guitar solo": "Solo de guitarra", "breakdown": "Breakdown", "drop": "Drop",
    "spoken word": "Falado", "end": "Fim",
}


def translate_section(tag: str) -> str:
    raw = tag.strip().removeprefix("[").removesuffix("]").strip()
    m = re.match(r"^(.*?)\s*(\d+)?$", raw)
    base = (m.group(1) if m else raw).strip().lower()
    name = SECTION_PT.get(base) or re.sub(r"\s*\d+$", "", raw)
    return f"{name} {m.group(2)}" if m and m.group(2) else name


def is_chorus(name: str) -> bool:
    return bool(re.search(r"refr|chorus|gancho|hook", name or "", re.I))


def parse_lyrics(text: str) -> tuple[list[dict], list[dict]]:
    """[Verse 1] abre seção; "(eco)" no fim de um verso vira linha própria. Retorna (lines, sections)."""
    lines: list[dict] = []
    sections: list[dict] = []
    current = None
    for raw in (text or "").splitlines():
        raw = raw.strip()
        if not raw:
            continue
        if re.fullmatch(r"\[.*\]", raw):
            current = {"name": translate_section(raw), "lines": []}
            sections.append(current)
            continue
        if current is None:
            current = {"name": "", "lines": []}
            sections.append(current)
        m = re.match(r"^(.+?)\s*(\([^()]+\))\s*$", raw)
        for part in ([m.group(1), m.group(2)] if m else [raw]):
            current["lines"].append(len(lines))
            lines.append({"text": part, "section": len(sections) - 1})
    return lines, sections


def norm(w: str) -> str:
    w = unicodedata.normalize("NFD", (w or "").lower())
    w = "".join(c for c in w if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9]", "", w)


def _similarity(a: str, b: str) -> int:
    if a == b:
        return 2
    n, m = len(a), len(b)
    if not n or not m:
        return -1
    prev = [0] * (m + 1)
    for i in range(1, n + 1):
        cur = [0] * (m + 1)
        for j in range(1, m + 1):
            cur[j] = prev[j - 1] + 1 if a[i - 1] == b[j - 1] else max(prev[j], cur[j - 1])
        prev = cur
    return 1 if 2 * prev[m] / (n + m) >= 0.6 else -1


def _r3(x: float) -> float:
    return round(x * 1000) / 1000


def align_lyrics(lines: list[dict], heard: list[dict]) -> dict:
    """Casa as palavras da letra com as ouvidas ({w,s,e}); as que faltam são interpoladas."""
    lw = [{"i": i, "w": w, "n": norm(w)} for i, l in enumerate(lines) for w in l["text"].split() if norm(w)]
    hw = [{**h, "n": norm(h["w"])} for h in heard if norm(h.get("w", ""))]
    N, M, GAP = len(lw), len(hw), -0.6
    S = [[0.0] * (M + 1) for _ in range(N + 1)]
    B = [[0] * (M + 1) for _ in range(N + 1)]
    for i in range(1, N + 1):
        S[i][0], B[i][0] = i * GAP, 1
    for j in range(1, M + 1):
        S[0][j], B[0][j] = j * GAP, 2
    cache: dict[tuple[str, str], int] = {}

    def sim(i: int, j: int) -> int:
        k = (lw[i]["n"], hw[j]["n"])
        if k not in cache:
            cache[k] = _similarity(*k)
        return cache[k]

    for i in range(1, N + 1):
        Si, Sp, Bi = S[i], S[i - 1], B[i]
        for j in range(1, M + 1):
            d = Sp[j - 1] + sim(i - 1, j - 1)
            u = Sp[j] + GAP
            le = Si[j - 1] + GAP
            best, k = d, 0
            if u > best:
                best, k = u, 1
            if le > best:
                best, k = le, 2
            Si[j], Bi[j] = best, k
    match: list[dict | None] = [None] * N
    i, j = N, M
    while i > 0 or j > 0:
        k = B[i][j] if i > 0 and j > 0 else (1 if i > 0 else 2)
        if k == 0:
            if sim(i - 1, j - 1) > 0:
                match[i - 1] = hw[j - 1]
            i, j = i - 1, j - 1
        elif k == 1:
            i -= 1
        else:
            j -= 1
    times: list[list[float] | None] = [[m["s"], max(m["e"], m["s"] + 0.05)] if m else None for m in match]
    for k in range(N):
        if times[k]:
            continue
        a = k - 1
        while a >= 0 and not times[a]:
            a -= 1
        b = k + 1
        while b < N and not times[b]:
            b += 1
        gap = b - a - 1
        t0 = times[a][1] if a >= 0 else (times[b][0] - 0.4 * gap if b < N else 0.0)
        t1 = times[b][0] if b < N else t0 + 0.4 * gap
        if a >= 0 and b < N and t1 - t0 > 0.4 * gap + 1.0:
            if lw[k]["i"] == lw[a]["i"]:
                t1 = t0 + 0.4 * gap
            else:
                t0 = t1 - 0.4 * gap
        step = (t1 - t0) / gap
        for n, kk in enumerate(range(a + 1, b)):
            times[kk] = [t0 + n * step, t0 + (n + 1) * step]
    out = [{"text": l["text"], "section": l.get("section", 0), "words": []} for l in lines]
    for k, x in enumerate(lw):
        out[x["i"]]["words"].append({"w": x["w"], "s": times[k][0], "e": times[k][1], "ok": match[k] is not None})
    finalize_lines(out)
    return {"lines": out, "matched": sum(1 for m in match if m), "total": N}


def finalize_lines(lines: list[dict]) -> list[dict]:
    last = 0.0
    for l in lines:
        if not l["words"]:
            l["words"] = [{"w": w, "s": last, "e": last + 0.3, "ok": False} for w in l["text"].split()]
        w0 = l["words"][0]
        if w0["e"] - w0["s"] > 0.9:
            w0["s"] = w0["e"] - 0.6
        for w in l["words"]:
            w["s"] = max(w["s"], last)
            w["e"] = max(w["e"], w["s"] + 0.05)
            last = w["s"]
            w["s"], w["e"] = _r3(w["s"]), _r3(w["e"])
        l["s"], l["e"] = l["words"][0]["s"], l["words"][-1]["e"]
    return lines


def shift_line(line: dict, delta: float) -> None:
    for w in line["words"]:
        w["s"], w["e"] = _r3(w["s"] + delta), _r3(w["e"] + delta)
    line["s"], line["e"] = line["words"][0]["s"], line["words"][-1]["e"]


def fix_order(lines: list[dict]) -> list[dict]:
    for i in range(1, len(lines)):
        if lines[i]["s"] < lines[i - 1]["s"]:
            shift_line(lines[i], lines[i - 1]["s"] - lines[i]["s"] + 0.05)
    return lines


def unheard_windows(lines: list[dict], duration: float, min_ratio: float = 0.3) -> list[dict]:
    """Trechos com versos inteiros que a IA não reconheceu — para ouvir de novo em janelas curtas."""
    def heard_line(l: dict) -> bool:
        ws = l["words"]
        return len(ws) < 2 or sum(1 for w in ws if w["ok"]) / len(ws) >= min_ratio

    out, i = [], 0
    while i < len(lines):
        if heard_line(lines[i]):
            i += 1
            continue
        j = i
        while j + 1 < len(lines) and not heard_line(lines[j + 1]):
            j += 1
        frm, to = 0.0, duration or 0.0
        for k in range(i - 1, -1, -1):
            ok = [w for w in lines[k]["words"] if w["ok"]]
            if ok:
                frm = ok[-1]["e"]
                break
        for k in range(j + 1, len(lines)):
            ok = [w for w in lines[k]["words"] if w["ok"]]
            if ok:
                to = ok[0]["s"]
                break
        if 3 <= to - frm <= 120:
            out.append({"from": max(0.0, frm - 0.5), "to": to + 0.5, "lines": list(range(i, j + 1))})
        i = j + 1
    return out


def sub_windows(frm: float, to: float, length: float = 12, overlap: float = 3) -> list[tuple[float, float]]:
    out, s = [], frm
    while s < to - 0.5:
        out.append((s, min(to, s + length)))
        if s + length >= to:
            break
        s += length - overlap
    return out


def merge_window_words(results: list[tuple[tuple[float, float], list[dict]]]) -> list[dict]:
    words = []
    for n, (win, ws) in enumerate(results):
        lo = (win[0] + results[n - 1][0][1]) / 2 if n > 0 else -math.inf
        hi = (results[n + 1][0][0] + win[1]) / 2 if n + 1 < len(results) else math.inf
        words += [w for w in ws if lo <= w["s"] < hi]
    return sorted(words, key=lambda w: w["s"])


def build_timeline(lines: list[dict]) -> list[dict]:
    starts = [max(l["s"] - 0.3, 0.0) for l in lines]
    out = []
    for i, l in enumerate(lines):
        nxt = lines[i + 1] if i + 1 < len(lines) else None
        end = l["e"] + 1.2
        if nxt and starts[i + 1] - l["e"] < 3.5:
            end = starts[i + 1]
        if nxt:
            end = min(end, max(starts[i + 1], starts[i] + 0.1))
        out.append({"index": i, "start": starts[i], "end": end, "line": l,
                    "next": nxt if nxt and nxt["s"] - l["e"] < 3.5 else None})
    return out


def fmt_clock(t: float, cents: bool = False) -> str:
    t = max(0.0, t)
    m = int(t // 60)
    s = t - m * 60
    return f"{m}:{s:05.2f}" if cents else f"{m}:{int(s):02d}"


def build_chapters(lines: list[dict], sections: list[dict], duration: float) -> list[dict]:
    ch = [{"t": 0, "name": "Intro"}]
    prev_end = 0.0
    for sec in sections:
        ls = [lines[i] for i in sec["lines"] if i < len(lines)]
        if not ls:
            continue
        start = math.floor(ls[0]["s"])
        if start - prev_end >= 15 and prev_end > 0:
            ch.append({"t": math.floor(prev_end), "name": "Instrumental"})
        ch.append({"t": start, "name": sec["name"] or "Parte"})
        prev_end = ls[-1]["e"]
    if duration and duration - prev_end >= 15:
        ch.append({"t": math.floor(prev_end), "name": "Outro"})
    ch.sort(key=lambda c: c["t"])
    while len(ch) > 1 and ch[1]["t"] < 10:
        ch[1]["t"] = 0
        ch.pop(0)
    k = 1
    while k < len(ch):
        if ch[k]["t"] - ch[k - 1]["t"] < 10:
            ch.pop(k if k - 1 == 0 else k - 1)
            k = 1
        else:
            k += 1
    if duration:
        while len(ch) > 1 and duration - ch[-1]["t"] < 10:
            ch.pop()
    return ch if len(ch) >= 3 else []


def suggest_cut(lines: list[dict], sections: list[dict], duration: float, max_len: float = 58) -> dict:
    """Trecho do Shorts: refrão final com a seção anterior (ex.: ponte), até ~1 min."""
    secs = []
    for s in sections:
        ls = [lines[i] for i in s["lines"] if i < len(lines)]
        if ls:
            secs.append({**s, "ls": ls})
    k = next((i for i in range(len(secs) - 1, -1, -1) if is_chorus(secs[i]["name"])), -1)
    if k >= 0:
        ch = secs[k]
        t0, t1 = ch["ls"][0]["s"], ch["ls"][-1]["e"]
        if t1 - t0 > max_len:
            fit = [l for l in ch["ls"] if l["e"] - t0 <= max_len]
            t1 = fit[-1]["e"] if fit else t0 + max_len
        elif k > 0 and t1 - secs[k - 1]["ls"][0]["s"] <= max_len - 2:
            t0 = secs[k - 1]["ls"][0]["s"]
    elif lines:
        frm = next((l for l in lines if l["s"] >= duration * 0.3), lines[0])
        t0 = frm["s"]
        fit = [l for l in lines if l["s"] >= t0 and l["e"] - t0 <= max_len]
        t1 = fit[-1]["e"] if fit else t0 + max_len
    else:
        t0, t1 = 0.0, min(duration, max_len)
    return {"start": round(max(0.0, t0 - 1.3), 1), "end": round(min(duration or math.inf, t1 + 3.4), 1)}


def to_lrc(lines: list[dict], title: str = "", artist: str = "") -> str:
    head = ([f"[ti:{title}]"] if title else []) + ([f"[ar:{artist}]"] if artist else [])
    body = [f"[{int(l['s'] // 60):02d}:{l['s'] - int(l['s'] // 60) * 60:05.2f}]{l['text']}" for l in lines]
    return "\n".join(head + body) + "\n"


def to_srt(timeline: list[dict], offset: float = 0.0, until: float = math.inf) -> str:
    def ts(t: float) -> str:
        t = max(0.0, t)
        ms = min(round((t % 1) * 1000), 999)
        return f"{int(t // 3600):02d}:{int(t % 3600 // 60):02d}:{int(t % 60):02d},{ms:03d}"
    evs = [ev for ev in timeline if ev["end"] > offset and ev["start"] < until]
    return "\n".join(f"{n + 1}\n{ts(max(ev['start'], offset) - offset)} --> {ts(min(ev['end'], until) - offset)}\n{ev['line']['text']}\n"
                     for n, ev in enumerate(evs))


# ------------------------------------------------------------------ textos para publicar

def _clip(s: str, n: int) -> str:
    return s if len(s) <= n else s[: n - 1].rstrip() + "…"


def _hashtags(raw: str) -> list[str]:
    return [h.lstrip("#").strip() for h in re.split(r"[,\s]+", raw or "") if h.strip().lstrip("#")]


def lyrics_for_description(lines: list[dict], sections: list[dict], keep=lambda l: True) -> str:
    out: list[str] = []
    for sec in sections:
        ls = [lines[i] for i in sec["lines"] if i < len(lines) and keep(lines[i])]
        if not ls:
            continue
        if out:
            out.append("")
        if sec["name"]:
            out.append(f"[{sec['name']}]")
        for l in ls:
            if re.fullmatch(r"\(.*\)", l["text"]) and out and not out[-1].startswith("["):
                out[-1] += f" {l['text']}"
            else:
                out.append(l["text"])
    return "\n".join(out)


def build_texts(meta: dict, lines: list[dict], sections: list[dict], chapters: list[dict], cut: dict | None) -> dict:
    title = meta.get("title") or "Sem título"
    artist, theme, about = meta.get("artist") or "", meta.get("theme") or "", meta.get("about") or ""
    art, ai_tool, rights = meta.get("art") or "", meta.get("ai_tool") or "", meta.get("rights") or ""
    tags = _hashtags(meta.get("hashtags") or "")
    hash_line = " ".join(f"#{t}" for t in tags[:3])
    credits = "\n".join(x for x in [
        artist and f"🎵 Música: {artist}" + (f" (criada com {ai_tool})" if ai_tool else ""),
        art and f"🎨 Arte: {art}", rights] if x)
    yt_title = _clip(f"{title} — {theme} (Lyric Video)" if theme else f"{title}{f' — {artist}' if artist else ''} (Lyric Video)", 100)
    yt_title_alt = _clip(f"{title} | {theme}" if theme else f"{title} | Letra", 100)
    chapter_block = ("⏱️ Capítulos\n" + "\n".join(f"{fmt_clock(c['t'])} {c['name']}" for c in chapters)) if chapters else ""
    yt_desc = "\n\n".join(x for x in [
        about or f'"{title}"{f" — {artist}" if artist else ""}.', credits, chapter_block,
        f"📝 Letra\n\n{lyrics_for_description(lines, sections)}", hash_line] if x)
    words: list[str] = [title, *tags, artist, *[s.strip() for s in theme.split("|")], "lyric video", "letra", "música", ai_tool]
    seen, uniq = set(), []
    for w in (x.lower() for x in words if x):
        if w not in seen:
            seen.add(w)
            uniq.append(w)
    yt_tags = ", ".join(uniq)
    while len(yt_tags) > 480:
        yt_tags = ", ".join(yt_tags.split(", ")[:-1])

    def in_cut(l: dict) -> bool:
        return bool(cut) and l.get("s") is not None and cut["start"] - 0.5 <= l["s"] < cut["end"]

    cut_lines = [l for l in lines if in_cut(l)]
    hook = (re.sub(r"[.!?…,;:]+$", "", cut_lines[0]["text"]) + "…") if cut_lines else title
    shorts_title = f"{hook} 🔴 {theme or title} #Shorts"
    if len(shorts_title) > 100:
        shorts_title = _clip(f"{hook} 🔴 {title} #Shorts", 100)
    shorts_desc = "\n\n".join(x for x in [
        _clip(about.split("\n")[0], 220) if about else f'Um trecho de "{title}". 🔴',
        f'🎧 Música completa com letra no canal: "{yt_title}"', credits,
        f"📝 Letra deste trecho\n{lyrics_for_description(lines, sections, in_cut)}" if cut_lines else "",
        " ".join([*(f"#{t}" for t in tags[:4]), "#Shorts"])] if x)
    social = "\n\n".join(x for x in [
        f'{hook} 🔴 "{title}"' + (f" — {theme}" if theme else ""),
        (f"🎵 {artist}" + (f" · feita com {ai_tool}" if ai_tool else "")) if artist else "",
        "Música completa com letra no YouTube.",
        " ".join([*(f"#{t}" for t in tags), "#música", "#letra"][:8])] if x)
    return {
        "youtube": {"title": yt_title, "title_alt": yt_title_alt, "description": yt_desc, "tags": yt_tags},
        "shorts": {"title": shorts_title, "description": shorts_desc,
                   "pinned_comment": "🎧 A música completa, com letra, está no canal! Qual parte você mais curtiu? 🔴"},
        "tiktok_kwai_reels": {"caption": social},
        "chapters": [{"time": fmt_clock(c["t"]), "seconds": c["t"], "name": c["name"]} for c in chapters],
    }
