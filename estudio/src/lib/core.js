// Lógica pura do Estúdio de Clipe: letra, alinhamento, linha do tempo, capítulos, corte e exportações de texto.
// Sem dependências de DOM: roda no navegador e no Node (testes).

const SECTION_PT = {
  intro: 'Intro', verse: 'Verso', 'pre-chorus': 'Pré-refrão', 'pre chorus': 'Pré-refrão', prechorus: 'Pré-refrão',
  chorus: 'Refrão', 'final chorus': 'Refrão final', 'post-chorus': 'Pós-refrão', 'post chorus': 'Pós-refrão',
  refrain: 'Refrão', hook: 'Gancho', bridge: 'Ponte', outro: 'Outro', instrumental: 'Instrumental',
  interlude: 'Interlúdio', solo: 'Solo', 'guitar solo': 'Solo de guitarra', breakdown: 'Breakdown', drop: 'Drop',
  'spoken word': 'Falado', end: 'Fim',
};

export function translateSection(tag) {
  const raw = tag.replace(/^\[|\]$/g, '').trim();
  const m = raw.match(/^(.*?)\s*(\d+)?$/);
  const base = (m?.[1] || raw).trim().toLowerCase();
  const name = SECTION_PT[base] || raw.replace(/\s*\d+$/, '');
  return m?.[2] ? `${name} ${m[2]}` : name;
}

export const isChorus = (name) => /refr|chorus|gancho|hook/i.test(name || '');

/** Lê a letra. "[Verse 1]" abre seção; "(eco)" no fim de um verso vira linha própria. */
export function parseLyrics(text) {
  const lines = [];
  const sections = [];
  let current = null;
  for (let raw of (text || '').split(/\r?\n/)) {
    raw = raw.trim();
    if (!raw) continue;
    if (/^\[.*\]$/.test(raw)) {
      current = { name: translateSection(raw), lines: [] };
      sections.push(current);
      continue;
    }
    if (!current) { current = { name: '', lines: [] }; sections.push(current); }
    const m = raw.match(/^(.+?)\s*(\([^()]+\))\s*$/);
    for (const part of m ? [m[1], m[2]] : [raw]) {
      current.lines.push(lines.length);
      lines.push({ text: part, section: sections.length - 1 });
    }
  }
  return { lines, sections };
}

export function norm(w) {
  return (w || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '');
}

function similarity(a, b) {
  if (a === b) return 2;
  // 2·LCS/(|a|+|b|) — parecido com o ratio do difflib
  const n = a.length, m = b.length;
  if (!n || !m) return -1;
  let prev = new Uint16Array(m + 1), cur = new Uint16Array(m + 1);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    [prev, cur] = [cur, prev];
  }
  return (2 * prev[m]) / (n + m) >= 0.6 ? 1 : -1;
}

/**
 * Casa as palavras da letra oficial com as palavras transcritas (programação dinâmica) e devolve
 * tempos por palavra. As que não casam são interpoladas entre as vizinhas.
 * @param lines  [{text}]  @param heard [{w, s, e}]
 * @returns {lines: [{text, s, e, words:[{w,s,e,ok}]}], matched, total}
 */
export function alignLyrics(lines, heard) {
  const lw = [];
  lines.forEach((l, i) => l.text.split(/\s+/).forEach((w) => { const n = norm(w); if (n) lw.push({ i, w, n }); }));
  const hw = heard.map((h) => ({ ...h, n: norm(h.w) })).filter((h) => h.n);
  const N = lw.length, M = hw.length, GAP = -0.6, W = M + 1;
  const S = new Float32Array((N + 1) * W), B = new Uint8Array((N + 1) * W);
  for (let i = 1; i <= N; i++) { S[i * W] = i * GAP; B[i * W] = 1; }
  for (let j = 1; j <= M; j++) { S[j] = j * GAP; B[j] = 2; }
  const simCache = new Map();
  const sim = (i, j) => {
    const k = lw[i].n + '|' + hw[j].n;
    let v = simCache.get(k);
    if (v === undefined) { v = similarity(lw[i].n, hw[j].n); simCache.set(k, v); }
    return v;
  };
  for (let i = 1; i <= N; i++) {
    for (let j = 1; j <= M; j++) {
      const d = S[(i - 1) * W + j - 1] + sim(i - 1, j - 1), u = S[(i - 1) * W + j] + GAP, l = S[i * W + j - 1] + GAP;
      let best = d, k = 0;
      if (u > best) { best = u; k = 1; }
      if (l > best) { best = l; k = 2; }
      S[i * W + j] = best; B[i * W + j] = k;
    }
  }
  const match = new Array(N).fill(null);
  let i = N, j = M;
  while (i > 0 || j > 0) {
    const k = i > 0 && j > 0 ? B[i * W + j] : (i > 0 ? 1 : 2);
    if (k === 0) { if (sim(i - 1, j - 1) > 0) match[i - 1] = hw[j - 1]; i--; j--; }
    else if (k === 1) i--;
    else j--;
  }
  const times = match.map((m) => (m ? [m.s, Math.max(m.e, m.s + 0.05)] : null));
  for (let k = 0; k < N; k++) {
    if (times[k]) continue;
    let a = k - 1; while (a >= 0 && !times[a]) a--;
    let b = k + 1; while (b < N && !times[b]) b++;
    const gap = b - a - 1;
    let t0 = a >= 0 ? times[a][1] : (b < N ? times[b][0] - 0.4 * gap : 0);
    let t1 = b < N ? times[b][0] : t0 + 0.4 * gap;
    if (a >= 0 && b < N && t1 - t0 > 0.4 * gap + 1.0) {
      if (lw[k].i === lw[a].i) t1 = t0 + 0.4 * gap; else t0 = t1 - 0.4 * gap;
    }
    const step = (t1 - t0) / gap;
    for (let n = 0, kk = a + 1; kk < b; kk++, n++) times[kk] = [t0 + n * step, t0 + (n + 1) * step];
  }
  const out = lines.map((l) => ({ text: l.text, section: l.section, words: [] }));
  lw.forEach((x, k) => out[x.i].words.push({ w: x.w, s: times[k][0], e: times[k][1], ok: !!match[k] }));
  finalizeLines(out);
  return { lines: out, matched: match.filter(Boolean).length, total: N };
}

/**
 * Trechos em que a IA não reconheceu quase nada (versos inteiros sem palavras casadas) — candidatos a serem
 * ouvidos de novo em janelas curtas. Retorna [{from, to, lines:[índices]}].
 */
export function unheardWindows(lines, duration, minRatio = 0.3) {
  const heardLine = (l) => l.words.length < 2 || l.words.filter((w) => w.ok).length / l.words.length >= minRatio;
  const out = [];
  let i = 0;
  while (i < lines.length) {
    if (heardLine(lines[i])) { i++; continue; }
    let j = i;
    while (j + 1 < lines.length && !heardLine(lines[j + 1])) j++;
    let from = 0, to = duration || 0;
    for (let k = i - 1; k >= 0 && !from; k--) { const ok = lines[k].words.filter((w) => w.ok); if (ok.length) from = ok[ok.length - 1].e; }
    for (let k = j + 1; k < lines.length; k++) { const ok = lines[k].words.find((w) => w.ok); if (ok) { to = ok.s; break; } }
    if (to - from >= 3 && to - from <= 120) out.push({ from: Math.max(0, from - 0.5), to: to + 0.5, lines: Array.from({ length: j - i + 1 }, (_, n) => i + n) });
    i = j + 1;
  }
  return out;
}

/** Divide uma janela em pedaços curtos sobrepostos (o Whisper ouve melhor trechos curtos depois de intro longa). */
export function subWindows(from, to, len = 12, overlap = 3) {
  const out = [];
  for (let s = from; s < to - 0.5; s += len - overlap) {
    out.push({ s, e: Math.min(to, s + len) });
    if (s + len >= to) break;
  }
  return out;
}

/** Junta palavras de janelas sobrepostas: cada palavra fica com a janela em que está mais ao centro. */
export function mergeWindowWords(results) {
  const words = [];
  results.forEach(({ win, words: ws }, n) => {
    const lo = n > 0 ? (win.s + results[n - 1].win.e) / 2 : -Infinity;
    const hi = n + 1 < results.length ? (results[n + 1].win.s + win.e) / 2 : Infinity;
    for (const w of ws) if (w.s >= lo && w.s < hi) words.push(w);
  });
  return words.sort((a, b) => a.s - b.s);
}

/** Ajustes finais: a 1ª palavra não absorve a pausa anterior; tempos crescentes; s/e da linha. */
export function finalizeLines(lines) {
  let last = 0;
  for (const l of lines) {
    if (!l.words.length) l.words = l.text.split(/\s+/).filter(Boolean).map((w) => ({ w, s: last, e: last + 0.3, ok: false }));
    const w0 = l.words[0];
    if (w0.e - w0.s > 0.9) w0.s = w0.e - 0.6;
    for (const w of l.words) {
      w.s = Math.max(w.s, last); w.e = Math.max(w.e, w.s + 0.05); last = w.s;
      w.s = round3(w.s); w.e = round3(w.e);
    }
    l.s = l.words[0].s; l.e = l.words[l.words.length - 1].e;
  }
  return lines;
}

/** Distribui as palavras de uma linha entre s e e, proporcional ao tamanho (sincronização manual). */
export function spreadWords(text, s, e) {
  const ws = text.split(/\s+/).filter(Boolean);
  const weights = ws.map((w) => Math.max(norm(w).length, 1) + 1);
  const total = weights.reduce((a, b) => a + b, 0);
  let t = s;
  return ws.map((w, k) => { const d = ((e - s) * weights[k]) / total; const o = { w, s: round3(t), e: round3(t + d), ok: false }; t += d; return o; });
}

/** Desloca uma linha inteira (palavras junto). */
export function shiftLine(line, delta) {
  for (const w of line.words) { w.s = round3(w.s + delta); w.e = round3(w.e + delta); }
  line.s = line.words[0].s; line.e = line.words[line.words.length - 1].e;
}

const round3 = (x) => Math.round(x * 1000) / 1000;

/** Quando cada linha aparece e some (mesma regra das legendas ASS validadas). */
export function buildTimeline(lines) {
  const starts = lines.map((l) => Math.max(l.s - 0.3, 0));
  return lines.map((l, i) => {
    const next = lines[i + 1];
    let end = l.e + 1.2;
    if (next && starts[i + 1] - l.e < 3.5) end = starts[i + 1];
    if (next) end = Math.min(end, Math.max(starts[i + 1], starts[i] + 0.1));
    return {
      index: i, start: starts[i], end, line: l,
      next: next && next.s - l.e < 3.5 ? next : null,
    };
  });
}

/** Progresso do karaokê da palavra k (0..1) no instante t. */
export function wordProgress(line, k, t) {
  const w = line.words[k];
  const d = (k + 1 < line.words.length ? line.words[k + 1].s : w.e) - w.s;
  return d <= 0 ? (t >= w.s ? 1 : 0) : Math.min(Math.max((t - w.s) / d, 0), 1);
}

export function fmtClock(t, cents = false) {
  t = Math.max(0, t);
  const m = Math.floor(t / 60), s = t - m * 60;
  return cents ? `${m}:${s.toFixed(2).padStart(5, '0')}` : `${m}:${String(Math.floor(s)).padStart(2, '0')}`;
}

/** Capítulos do YouTube: 1º em 0:00, cada um com 10s+, pelo menos 3. */
export function buildChapters(lines, sections, duration) {
  const ch = [{ t: 0, name: 'Intro' }];
  let prevEnd = 0;
  sections.forEach((sec) => {
    const ls = sec.lines.map((i) => lines[i]).filter(Boolean);
    if (!ls.length) return;
    const start = Math.floor(ls[0].s);
    if (start - prevEnd >= 15 && prevEnd > 0) ch.push({ t: Math.floor(prevEnd), name: 'Instrumental' });
    ch.push({ t: start, name: sec.name || 'Parte' });
    prevEnd = ls[ls.length - 1].e;
  });
  if (duration && duration - prevEnd >= 15) ch.push({ t: Math.floor(prevEnd), name: 'Outro' });
  ch.sort((a, b) => a.t - b.t);
  // remove capítulos colados no início (ex.: letra que começa em 0:03)
  while (ch.length > 1 && ch[1].t < 10) { ch[1].t = 0; ch.shift(); }
  for (let k = 1; k < ch.length; k++) {
    if (ch[k].t - ch[k - 1].t < 10) { ch.splice(k - 1 === 0 ? k : k - 1, 1); k = 0; }
  }
  if (duration) while (ch.length > 1 && duration - ch[ch.length - 1].t < 10) ch.pop();
  return ch.length >= 3 ? ch : [];
}

/** Sugere o trecho do Shorts: refrão final com a seção anterior (ex.: ponte), até ~58s. */
export function suggestCut(lines, sections, duration, maxLen = 58) {
  const withLines = sections.map((s) => ({ ...s, ls: s.lines.map((i) => lines[i]).filter(Boolean) })).filter((s) => s.ls.length);
  const end = (s) => s.ls[s.ls.length - 1].e;
  const start = (s) => s.ls[0].s;
  let k = -1;
  for (let i = withLines.length - 1; i >= 0; i--) if (isChorus(withLines[i].name)) { k = i; break; }
  let t0, t1;
  if (k >= 0) {
    const ch = withLines[k];
    t1 = end(ch);
    t0 = start(ch);
    if (t1 - t0 > maxLen) {
      const ls = ch.ls.filter((l) => l.e - t0 <= maxLen);
      t1 = ls.length ? ls[ls.length - 1].e : t0 + maxLen;
    } else if (k > 0 && t1 - start(withLines[k - 1]) <= maxLen - 2) t0 = start(withLines[k - 1]);
  } else if (lines.length) {
    const from = lines.find((l) => l.s >= duration * 0.3) || lines[0];
    t0 = from.s;
    const ls = lines.filter((l) => l.s >= t0 && l.e - t0 <= maxLen);
    t1 = ls.length ? ls[ls.length - 1].e : t0 + maxLen;
  } else {
    t0 = 0; t1 = Math.min(duration, maxLen);
  }
  const a = Math.max(0, t0 - 1.3);
  const b = Math.min(duration || Infinity, t1 + 3.4);
  return { start: round1(a), end: round1(b) };
}
const round1 = (x) => Math.round(x * 10) / 10;

export function toLRC(lines, meta = {}) {
  const head = [];
  if (meta.title) head.push(`[ti:${meta.title}]`);
  if (meta.artist) head.push(`[ar:${meta.artist}]`);
  const body = lines.map((l) => {
    const m = Math.floor(l.s / 60), s = l.s - m * 60;
    return `[${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}]${l.text}`;
  });
  return [...head, ...body].join('\n') + '\n';
}

export function toSRT(timeline, offset = 0, until = Infinity) {
  const ts = (t) => {
    t = Math.max(0, t);
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = Math.floor(t % 60), ms = Math.round((t % 1) * 1000);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(Math.min(ms, 999)).padStart(3, '0')}`;
  };
  return timeline
    .filter((ev) => ev.end > offset && ev.start < until)
    .map((ev, n) => `${n + 1}\n${ts(Math.max(ev.start, offset) - offset)} --> ${ts(Math.min(ev.end, until) - offset)}\n${ev.line.text}\n`)
    .join('\n');
}

// ------------------------------------------------------------------ textos para publicar

const clip = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…');
const hashtagList = (raw) => (raw || '').split(/[,\s]+/).map((h) => h.replace(/^#/, '').trim()).filter(Boolean);

export function lyricsForDescription(lines, sections, filter = () => true) {
  const out = [];
  sections.forEach((sec) => {
    const ls = sec.lines.map((i) => lines[i]).filter((l) => l && filter(l));
    if (!ls.length) return;
    if (out.length) out.push('');
    if (sec.name) out.push(`[${sec.name}]`);
    // junta o eco "(…)" de volta na linha anterior, como na letra original
    for (const l of ls) {
      if (/^\(.*\)$/.test(l.text) && out.length && !out[out.length - 1].startsWith('[')) out[out.length - 1] += ` ${l.text}`;
      else out.push(l.text);
    }
  });
  return out.join('\n');
}

export function buildTexts({ meta, lines, sections, chapters, cut }) {
  const { title = 'Sem título', artist = '', theme = '', about = '', art = '', aiTool = '', rights = '', hashtags = '' } = meta;
  const tags = hashtagList(hashtags);
  const hashLine = tags.slice(0, 3).map((t) => `#${t}`).join(' ');
  const credits = [
    artist && `🎵 Música: ${artist}${aiTool ? ` (criada com ${aiTool})` : ''}`,
    art && `🎨 Arte: ${art}`,
    rights,
  ].filter(Boolean).join('\n');

  const ytTitle = clip(theme ? `${title} — ${theme} (Lyric Video)` : `${title}${artist ? ` — ${artist}` : ''} (Lyric Video)`, 100);
  const ytTitleAlt = clip(theme ? `${title} | ${theme}` : `${title} | Letra`, 100);
  const chapterBlock = chapters.length ? `⏱️ Capítulos\n${chapters.map((c) => `${fmtClock(c.t)} ${c.name}`).join('\n')}` : '';
  const ytDesc = [
    about || `"${title}"${artist ? ` — ${artist}` : ''}.`,
    credits,
    chapterBlock,
    `📝 Letra\n\n${lyricsForDescription(lines, sections)}`,
    hashLine,
  ].filter(Boolean).join('\n\n');
  const tagWords = [title, ...tags, artist, theme.split('|').map((s) => s.trim()), 'lyric video', 'letra', 'música', aiTool]
    .flat().filter(Boolean).map((s) => s.toLowerCase());
  let ytTags = [...new Set(tagWords)].join(', ');
  while (ytTags.length > 480) ytTags = ytTags.split(', ').slice(0, -1).join(', ');

  const inCut = (l) => cut && l.s >= cut.start - 0.5 && l.s < cut.end;
  const cutLines = lines.filter(inCut);
  const hook = cutLines[0] ? cutLines[0].text.replace(/[.!?…,;:]+$/, '') + '…' : title;
  let shortsTitle = `${hook} 🔴 ${theme || title} #Shorts`;
  if (shortsTitle.length > 100) shortsTitle = clip(`${hook} 🔴 ${title} #Shorts`, 100);
  const shortsDesc = [
    about ? clip(about.split(/\n/)[0], 220) : `Um trecho de "${title}". 🔴`,
    `🎧 Música completa com letra no canal: "${ytTitle}"`,
    credits,
    cutLines.length ? `📝 Letra deste trecho\n${lyricsForDescription(lines, sections, inCut)}` : '',
    [...tags.slice(0, 4).map((t) => `#${t}`), '#Shorts'].join(' '),
  ].filter(Boolean).join('\n\n');
  const pinned = `🎧 A música completa, com letra, está no canal! Qual parte você mais curtiu? 🔴`;
  const social = [
    `${hook} 🔴 "${title}"${theme ? ` — ${theme}` : ''}`,
    artist ? `🎵 ${artist}${aiTool ? ` · feita com ${aiTool}` : ''}` : '',
    `Música completa com letra no YouTube.`,
    [...tags.map((t) => `#${t}`), '#música', '#letra'].slice(0, 8).join(' '),
  ].filter(Boolean).join('\n\n');
  return { ytTitle, ytTitleAlt, ytDesc, ytTags, shortsTitle, shortsDesc, pinned, social };
}
