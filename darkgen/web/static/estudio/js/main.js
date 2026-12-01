import * as C from './core.js';
import { readID3, writeID3 } from './id3.js';
import { LAYOUTS, FONT, makeScene, drawFrame, exportMp4, squareCover } from './render.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const state = {
  file: null, bytes: null, audio: null, duration: 0, isMp3: false,
  img: null, imgSource: '',
  parsed: { lines: [], sections: [] },
  lines: null, heard: null, level: null, offset: 0, stats: null,
  timeline: [], cut: null, cutAuto: true, layout: 'youtube', scene: null,
  tap: null, exporting: null, worker: null,
};

const player = $('#player');
const lyricsEl = $('#f-lyrics');
const pv = $('#preview');
const pctx = pv.getContext('2d');

// ------------------------------------------------------------------ utilidades

const debounce = (fn, ms = 250) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
const safeName = (s) => (s || 'clipe').replace(/[\\/:*?"<>|]+/g, '').trim() || 'clipe';
const mb = (n) => `${(n / 1048576).toFixed(n > 1048576 * 10 ? 0 : 1)} MB`;
const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function parseClock(str) {
  str = String(str).trim().replace(',', '.');
  if (!str) return NaN;
  const parts = str.split(':').map(Number);
  if (parts.some(isNaN)) return NaN;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

function setStatus(el, html, kind = '') {
  el.hidden = !html;
  el.className = `status ${kind}`;
  el.innerHTML = html || '';
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000 * 10);
  return url;
}

function meta() {
  return {
    title: $('#f-title').value.trim(), artist: $('#f-artist').value.trim(),
    theme: $('#t-theme').value.trim(), about: $('#t-about').value.trim(), art: $('#t-art').value.trim(),
    aiTool: $('#t-ai').value.trim(), rights: $('#t-rights').value.trim(), hashtags: $('#t-tags').value.trim(),
  };
}

// ------------------------------------------------------------------ sessão salva (por arquivo de música)

const FIELDS = ['f-title', 'f-artist', 't-theme', 't-about', 't-art', 't-ai', 't-rights', 't-tags'];
const sessionKey = () => state.file && `estudio:v1:${state.file.name}:${state.file.size}`;

const save = debounce(() => {
  const key = sessionKey();
  if (!key) return;
  const rec = {
    lyrics: lyricsEl.value, heard: state.heard, level: state.level, offset: state.offset,
    lines: state.lines, cut: state.cut, cutAuto: state.cutAuto, fields: Object.fromEntries(FIELDS.map((id) => [id, $('#' + id).value])),
    opts: { zoom: $('#o-zoom').checked, title: $('#o-title').checked, color: $('#o-color').value, lyricY: $('#o-lyricy').value },
  };
  try { localStorage.setItem(key, JSON.stringify(rec)); } catch (e) { /* sem espaço ou bloqueado: segue sem salvar */ }
}, 600);

function restore() {
  let rec = null;
  try { rec = JSON.parse(localStorage.getItem(sessionKey()) || 'null'); } catch (e) { rec = null; }
  if (!rec) return false;
  if (rec.lyrics) lyricsEl.value = rec.lyrics;
  for (const [id, v] of Object.entries(rec.fields || {})) if (v && $('#' + id)) $('#' + id).value = v;
  if (rec.opts) {
    $('#o-zoom').checked = rec.opts.zoom !== false; $('#o-title').checked = rec.opts.title !== false;
    if (rec.opts.color) $('#o-color').value = rec.opts.color;
    if (rec.opts.lyricY) $('#o-lyricy').value = rec.opts.lyricY;
  }
  state.heard = rec.heard || null; state.level = rec.level || null; state.offset = rec.offset || 0;
  state.lines = rec.lines || null; state.cut = rec.cut || null; state.cutAuto = rec.cutAuto !== false;
  return true;
}

// ------------------------------------------------------------------ arquivos

async function loadAudio(file) {
  if (!file) return;
  // outra música: começa do zero (a sessão salva dela, se houver, é restaurada abaixo)
  if (state.file && state.file !== file) { ['f-title', 'f-artist'].forEach((id) => { $('#' + id).value = ''; }); lyricsEl.value = ''; }
  state.file = file;
  $('#audio-name').textContent = file.name;
  $('#drop-audio').classList.add('ok');
  const bytes = await file.arrayBuffer();
  state.bytes = bytes;
  const head = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
  state.isMp3 = /\.mp3$/i.test(file.name) || file.type === 'audio/mpeg' || (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33);
  const tags = state.isMp3 ? readID3(bytes) : {};
  player.src = URL.createObjectURL(file);
  player.hidden = false;
  state.heard = null; state.lines = null; state.cut = null; state.cutAuto = true; state.offset = 0; state.stats = null;
  const restored = restore();
  if (!$('#f-title').value && tags.title) $('#f-title').value = tags.title;
  if (!$('#f-title').value) $('#f-title').value = file.name.replace(/\.[^.]+$/, '').replace(/^[0-9a-f]{8}-/, '').replace(/_/g, ' ');
  if (!$('#f-artist').value && tags.artist) $('#f-artist').value = tags.artist;
  if (!lyricsEl.value.trim() && tags.lyrics) lyricsEl.value = tags.lyrics;
  if (!state.img && tags.picture) await setCover(new Blob([tags.picture.data], { type: tags.picture.mime }), 'capa do MP3');
  try {
    state.audio = await new OfflineAudioContext(2, 48000, 48000).decodeAudioData(bytes.slice(0));
    state.duration = state.audio.duration;
  } catch (e) {
    setStatus($('#sync-status'), `Não consegui ler este áudio (${escapeHtml(e.message || String(e))}). Tente um MP3 ou WAV.`, 'bad');
    return;
  }
  reparse({ keepLines: restored });
  if (restored && state.lines) setStatus($('#sync-status'), 'Sincronização anterior desta música restaurada.', 'good');
  updateButtons();
}

async function setCover(blob, name) {
  try {
    state.img = await createImageBitmap(blob);
  } catch (e) {
    alert('Não consegui abrir esta imagem.');
    return;
  }
  state.imgSource = name;
  const thumb = $('#cover-thumb');
  thumb.src = URL.createObjectURL(blob); thumb.hidden = false;
  $('#cover-ico').hidden = true;
  $('#cover-name').textContent = name;
  $('#drop-cover').classList.add('ok');
  rebuildScene();
  updateButtons();
}

function wireDrop(zone, input, handler) {
  input.addEventListener('change', () => input.files[0] && handler(input.files[0]));
  zone.addEventListener('dragover', (e) => { e.preventDefault(); zone.classList.add('over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); zone.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) handler(f); });
}

// ------------------------------------------------------------------ letra e sincronização

function reparse({ keepLines = false } = {}) {
  state.parsed = C.parseLyrics(lyricsEl.value);
  const pl = state.parsed.lines;
  const same = state.lines && state.lines.length === pl.length && state.lines.every((l, i) => l.text === pl[i].text);
  if (state.heard && !(keepLines && same)) {
    const r = C.alignLyrics(pl, state.heard);
    state.lines = r.lines; state.stats = r;
    if (state.offset) state.lines.forEach((l) => C.shiftLine(l, state.offset));
  } else if (!same) {
    state.lines = null;
  }
  if (state.lines) state.lines.forEach((l, i) => { l.section = pl[i].section; });
  refreshTimeline();
}

function refreshTimeline() {
  state.timeline = state.lines ? C.buildTimeline(state.lines) : [];
  if (state.lines && (!state.cut || state.cutAuto)) state.cut = C.suggestCut(state.lines, state.parsed.sections, state.duration);
  else if (!state.cut && state.duration) { state.cut = { start: 0, end: Math.min(state.duration, 58) }; state.cutAuto = true; }
  renderTiming();
  renderCut();
  updateTexts();
  drawPreview();
  updateButtons();
  save();
}

function renderTiming() {
  const box = $('#timing'), list = $('#timing-list');
  if (!state.lines) { box.hidden = true; return; }
  box.hidden = false;
  const st = state.stats;
  $('#timing-stats').textContent = state.heard
    ? `${st ? `${st.matched} de ${st.total} palavras reconhecidas` : 'sincronizado com IA'}${state.offset ? ` · ajuste ${state.offset > 0 ? '+' : ''}${state.offset.toFixed(1)}s` : ''}`
    : 'sincronizado no toque';
  let html = '', lastSec = -1;
  state.lines.forEach((l, i) => {
    if (l.section !== lastSec) {
      lastSec = l.section;
      const name = state.parsed.sections[l.section]?.name;
      if (name) html += `<div class="tsec">${escapeHtml(name)}</div>`;
    }
    const weak = state.heard && l.words.filter((w) => w.ok).length < l.words.length / 2;
    html += `<div class="trow" data-i="${i}">
      <button data-play="${i}" title="Ouvir a partir daqui">▶</button>
      <input class="mono" data-time="${i}" value="${C.fmtClock(l.s, true)}" aria-label="Início do verso">
      <span class="nudge"><button data-nudge="-0.1" data-i="${i}" title="Adiantar 0,1s">−</button><button data-nudge="0.1" data-i="${i}" title="Atrasar 0,1s">+</button></span>
      <span class="txt${weak ? ' weak' : ''}" title="${weak ? 'Poucas palavras reconhecidas: confira este tempo' : ''}">${escapeHtml(l.text)}</span>
    </div>`;
  });
  list.innerHTML = html;
}

function afterTimingEdit() {
  state.lines.forEach((l, i) => { if (i && l.s < state.lines[i - 1].s) C.shiftLine(l, state.lines[i - 1].s - l.s + 0.05); });
  state.timeline = C.buildTimeline(state.lines);
  $$('#timing-list [data-time]').forEach((inp) => { inp.value = C.fmtClock(state.lines[+inp.dataset.time].s, true); });
  updateTexts(); drawPreview(); save();
}

$('#timing-list').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.play) {
    player.currentTime = Math.max(0, state.lines[+b.dataset.play].s - 1.5);
    player.play();
  } else if (b.dataset.nudge) {
    C.shiftLine(state.lines[+b.dataset.i], parseFloat(b.dataset.nudge));
    afterTimingEdit();
  }
});
$('#timing-list').addEventListener('change', (e) => {
  const i = e.target.dataset.time;
  if (i === undefined) return;
  const t = parseClock(e.target.value);
  if (isNaN(t)) { e.target.value = C.fmtClock(state.lines[+i].s, true); return; }
  C.shiftLine(state.lines[+i], t - state.lines[+i].s);
  afterTimingEdit();
});
$$('[data-shift]').forEach((b) => b.addEventListener('click', () => {
  const d = parseFloat(b.dataset.shift);
  state.lines.forEach((l) => C.shiftLine(l, d));
  state.offset = Math.round((state.offset + d) * 10) / 10;
  afterTimingEdit(); renderTiming();
}));

async function resample16k(buf) {
  const off = new OfflineAudioContext(1, Math.ceil(buf.duration * 16000), 16000);
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

function asrRequest(payload, onEvent) {
  if (!state.worker) {
    state.worker = new Worker(new URL('./asr-worker.js', import.meta.url), { type: 'module' });
    state.pending = new Map();
    state.worker.onmessage = ({ data }) => {
      state.onAsrEvent?.(data);
      const p = data.id !== undefined && state.pending.get(data.id);
      if (!p) return;
      if (data.type === 'done') { state.pending.delete(data.id); p.resolve(data); }
      else if (data.type === 'error') { state.pending.delete(data.id); p.reject(new Error(data.message)); }
    };
    state.worker.onerror = (e) => {
      for (const p of state.pending.values()) p.reject(new Error(e.message || 'não foi possível carregar a IA'));
      state.pending.clear();
      state.worker = null;
    };
  }
  state.onAsrEvent = onEvent;
  const id = (state.reqId = (state.reqId || 0) + 1);
  return new Promise((resolve, reject) => {
    state.pending.set(id, { resolve, reject });
    state.worker.postMessage({ ...payload, id }, [payload.audio.buffer]);
  });
}

async function runASR() {
  const status = $('#sync-status');
  if (!state.audio) return;
  if (!state.parsed.lines.length) { setStatus(status, 'Cole a letra no passo 2 antes de sincronizar: a IA usa a sua letra como referência.', 'bad'); return; }
  $('#btn-asr').disabled = true; $('#btn-tap').disabled = true;
  const model = $('#f-model').value, language = $('#f-lang').value;
  const files = {};
  const started = performance.now();
  let stage = 'loading', note = '';
  const tick = () => {
    const secs = Math.round((performance.now() - started) / 1000);
    if (stage === 'loading') {
      const tot = Object.values(files).reduce((a, f) => a + (f.total || 0), 0);
      const got = Object.values(files).reduce((a, f) => a + (f.loaded || 0), 0);
      const pct = tot ? Math.round((got / tot) * 100) : 0;
      setStatus(status, `<div class="row"><span>Baixando o modelo de IA${tot ? ` · ${mb(got)} de ${mb(tot)}` : '…'}</span><span class="spacer"></span><span class="muted">${secs}s</span></div><div class="bar"><i style="width:${pct}%"></i></div>`);
    } else {
      setStatus(status, `<div class="row"><span>${note || 'Ouvindo a música e encaixando a letra… (costuma levar de 1 a 3 min)'}</span><span class="spacer"></span><span class="muted">${secs}s</span></div><div class="bar"><i style="width:100%;opacity:.35"></i></div>`);
    }
  };
  const onEvent = (data) => {
    if (data.type === 'download') files[data.file] = data;
    else if (data.type === 'status') { stage = data.stage; tick(); }
  };
  tick();
  const timer = setInterval(tick, 1000);
  try {
    const audio16 = await resample16k(state.audio);
    const first = await asrRequest({ audio: audio16.slice(), model, language }, onEvent);
    let heard = first.words;
    // 2ª passada: versos sem nenhuma palavra reconhecida (ex.: após intro instrumental longa) são ouvidos de novo em janelas curtas
    const gaps = C.unheardWindows(C.alignLyrics(state.parsed.lines, heard).lines, state.duration);
    let fixed = 0;
    for (const [n, g] of gaps.entries()) {
      note = `Ouvindo de novo ${gaps.length > 1 ? `o trecho ${n + 1} de ${gaps.length}` : 'um trecho'} em que a IA não pegou a letra (${C.fmtClock(g.from)}–${C.fmtClock(g.to)})…`;
      tick();
      const results = [];
      for (const win of C.subWindows(g.from, g.to)) {
        const slice = audio16.slice(Math.floor(win.s * 16000), Math.ceil(win.e * 16000));
        const r = await asrRequest({ audio: slice, model, language, offset: win.s }, onEvent);
        results.push({ win, words: r.words });
      }
      const extra = C.mergeWindowWords(results);
      const candidate = heard.filter((w) => w.s < g.from || w.s >= g.to).concat(extra).sort((x, y) => x.s - y.s);
      const before = C.alignLyrics(state.parsed.lines, heard).matched;
      if (C.alignLyrics(state.parsed.lines, candidate).matched > before) { heard = candidate; fixed++; }
    }
    clearInterval(timer);
    state.heard = heard; state.level = first.level; state.offset = 0; state.lines = null; state.cutAuto = true;
    reparse();
    const r = state.stats;
    const pct = r.total ? r.matched / r.total : 0;
    const secs = Math.round((performance.now() - started) / 1000);
    const msg = `Pronto em ${secs}s: ${r.matched} de ${r.total} palavras da letra encontradas na música.`
      + (fixed ? ` (${fixed === 1 ? 'Um trecho foi ouvido' : `${fixed} trechos foram ouvidos`} de novo para achar versos perdidos.)` : '')
      + (first.level === 'segment' ? ' Este modelo só deu tempos por trecho: os tempos das palavras foram estimados.' : '')
      + (pct < 0.5 ? ' A IA reconheceu pouco da letra: confira os tempos abaixo (▶) ou use "Sincronizar no toque".' : ' Confira ouvindo a prévia; versos em amarelo tiveram poucas palavras reconhecidas.');
    setStatus(status, msg, pct < 0.5 ? 'bad' : 'good');
  } catch (e) {
    setStatus(status, `A IA falhou: ${escapeHtml(e.message || String(e))}. Verifique a conexão e tente de novo, ou use "Sincronizar no toque".`, 'bad');
  } finally {
    clearInterval(timer);
    $('#btn-asr').disabled = false; $('#btn-tap').disabled = false;
  }
}

// ---------- sincronização no toque

function tapRender() {
  const pl = state.parsed.lines, i = state.tap.marks.length;
  $('#tap-now').textContent = pl[i] ? pl[i].text : 'Pronto!';
  $('#tap-next').textContent = pl[i + 1] ? `depois: ${pl[i + 1].text}` : '';
}

function startTap() {
  if (!state.audio) return;
  if (!state.parsed.lines.length) { setStatus($('#sync-status'), 'Cole a letra no passo 2 primeiro.', 'bad'); return; }
  state.tap = { marks: [] };
  $('#tap-box').hidden = false;
  setStatus($('#sync-status'), 'Aperte <kbd>Espaço</kbd> (ou o botão) exatamente quando cada verso começar a ser cantado.', '');
  player.currentTime = 0; player.play();
  tapRender();
}

function tapMark() {
  if (!state.tap) return;
  const pl = state.parsed.lines;
  state.tap.marks.push(Math.max(0, player.currentTime - 0.12));
  if (state.tap.marks.length >= pl.length) tapFinish(); else tapRender();
}

function tapUndo() {
  if (!state.tap?.marks.length) return;
  const t = state.tap.marks.pop();
  player.currentTime = Math.max(0, t - 3);
  tapRender();
}

function tapFinish() {
  const pl = state.parsed.lines, m = state.tap.marks;
  state.tap = null; $('#tap-box').hidden = true;
  if (m.length < pl.length) { setStatus($('#sync-status'), 'Sincronização no toque cancelada.', ''); return; }
  const lines = pl.map((l, i) => {
    const n = l.text.split(/\s+/).length;
    const e = Math.min(i + 1 < m.length ? m[i + 1] - 0.1 : m[i] + 3, m[i] + Math.max(1.2, n * 0.55));
    return { text: l.text, section: l.section, words: C.spreadWords(l.text, m[i], Math.max(e, m[i] + 0.4)) };
  });
  state.lines = C.finalizeLines(lines);
  state.heard = null; state.level = 'tap'; state.offset = 0; state.stats = null; state.cutAuto = true;
  setStatus($('#sync-status'), 'Versos marcados. Ajuste fino com ▶ e −/+ se precisar.', 'good');
  refreshTimeline();
}

document.addEventListener('keydown', (e) => {
  if (!state.tap || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); tapMark(); }
  else if (e.code === 'Backspace') { e.preventDefault(); tapUndo(); }
  else if (e.code === 'Escape') { tapFinish(); }
});

// ------------------------------------------------------------------ prévia

function sceneOpts(layout = state.layout) {
  return {
    layout, title: $('#f-title').value.trim(), showTitle: $('#o-title').checked, zoom: $('#o-zoom').checked,
    lyricY: parseFloat($('#o-lyricy').value), color: $('#o-color').value,
  };
}

function rebuildScene() {
  $('#o-lyricy-wrap').hidden = state.layout === 'youtube';
  $('#cut-box').hidden = state.layout !== 'shorts';
  const L = LAYOUTS[state.layout];
  if (pv.width !== L.W || pv.height !== L.H) { pv.width = L.W; pv.height = L.H; }
  if (!state.img) return;
  state.scene = makeScene(state.img, sceneOpts());
  $('#preview-empty').hidden = true;
  drawPreview();
}

function drawPreview() {
  if (!state.scene) return;
  const t = player.currentTime || 0;
  const tl = state.layout === 'shorts' && state.cut ? t - state.cut.start : t;
  drawFrame(pctx, state.scene, state.timeline, t, Math.max(0, tl));
  $('#preview-time').textContent = `${C.fmtClock(t)} / ${C.fmtClock(state.duration)}`;
}

let raf = 0;
function loop() {
  if (state.layout === 'shorts' && state.cut && player.currentTime >= state.cut.end) player.pause();
  drawPreview();
  highlightRow();
  if (!player.paused) raf = requestAnimationFrame(loop);
}
player.addEventListener('play', () => { $('#btn-play').textContent = '❚❚ Pausar'; cancelAnimationFrame(raf); loop(); });
player.addEventListener('pause', () => { $('#btn-play').textContent = '▶ Tocar'; drawPreview(); });
player.addEventListener('seeked', () => { drawPreview(); highlightRow(); });

let lastRow = -1;
function highlightRow() {
  if (!state.lines) return;
  const t = player.currentTime;
  let i = -1;
  for (let k = 0; k < state.lines.length; k++) { if (state.lines[k].s - 0.3 <= t) i = k; else break; }
  if (i === lastRow) return;
  lastRow = i;
  const list = $('#timing-list');
  list.querySelector('.trow.now')?.classList.remove('now');
  const row = list.querySelector(`.trow[data-i="${i}"]`);
  if (row) {
    row.classList.add('now');
    if (!player.paused) {
      const top = row.offsetTop - list.offsetTop;
      if (top < list.scrollTop + 24 || top > list.scrollTop + list.clientHeight - 48) list.scrollTop = top - list.clientHeight / 3;
    }
  }
}

$('#btn-play').addEventListener('click', () => {
  if (!player.paused) { player.pause(); return; }
  if (state.layout === 'shorts' && state.cut && (player.currentTime < state.cut.start || player.currentTime >= state.cut.end - 0.2)) player.currentTime = state.cut.start;
  player.play();
});

$('#layout-tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-layout]');
  if (!b) return;
  $$('#layout-tabs button').forEach((x) => x.classList.toggle('active', x === b));
  state.layout = b.dataset.layout;
  if (state.layout === 'shorts' && state.cut && player.paused) player.currentTime = state.cut.start + 4;
  rebuildScene();
});
['o-zoom', 'o-title', 'o-color', 'o-lyricy'].forEach((id) => $('#' + id).addEventListener('input', () => { rebuildScene(); save(); }));

// ---------- corte do Shorts

function renderCut() {
  if (!state.cut) return;
  $('#cut-start').value = C.fmtClock(state.cut.start, true).replace(/(\.\d)\d$/, '$1');
  $('#cut-end').value = C.fmtClock(state.cut.end, true).replace(/(\.\d)\d$/, '$1');
  const len = state.cut.end - state.cut.start;
  $('#cut-len').textContent = `${len.toFixed(1)}s${len > 180 ? ' · passa de 3 min!' : ''}`;
}
function cutEdited() {
  const a = parseClock($('#cut-start').value), b = parseClock($('#cut-end').value);
  if (!isNaN(a) && !isNaN(b) && b > a + 1) { state.cut = { start: Math.max(0, a), end: Math.min(b, state.duration || b) }; state.cutAuto = false; }
  renderCut(); updateTexts(); drawPreview(); save();
}
$('#cut-start').addEventListener('change', cutEdited);
$('#cut-end').addEventListener('change', cutEdited);
$('#btn-cut-suggest').addEventListener('click', () => {
  if (!state.lines) return;
  state.cut = C.suggestCut(state.lines, state.parsed.sections, state.duration); state.cutAuto = true;
  renderCut(); updateTexts(); save();
  player.currentTime = state.cut.start; drawPreview();
});

// ------------------------------------------------------------------ textos

function updateTexts() {
  const lines = state.lines || state.parsed.lines;
  const chapters = state.lines ? C.buildChapters(state.lines, state.parsed.sections, state.duration) : [];
  const tx = C.buildTexts({ meta: meta(), lines, sections: state.parsed.sections, chapters, cut: state.lines ? state.cut : null });
  $$('.out').forEach((el) => {
    const v = tx[el.dataset.key] || '';
    el.textContent = v;
    const copy = document.createElement('button');
    copy.className = 'copy mini'; copy.textContent = 'Copiar';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(v); copy.textContent = 'Copiado ✓'; }
      catch (e) { copy.textContent = 'Selecione e copie'; }
      setTimeout(() => { copy.textContent = 'Copiar'; }, 1500);
    });
    el.appendChild(copy);
    if (/Title/.test(el.dataset.key)) {
      const c = document.createElement('span');
      c.className = 'count'; c.textContent = `${[...v].length}/100`;
      el.appendChild(c);
    }
  });
}
FIELDS.forEach((id) => $('#' + id).addEventListener('input', debounce(() => { updateTexts(); if (id === 'f-title') rebuildScene(); save(); }, 200)));
lyricsEl.addEventListener('input', debounce(() => reparse(), 500));

// ------------------------------------------------------------------ exportar

function updateButtons() {
  const hasAV = !!(state.audio && state.img);
  const canVideo = 'VideoEncoder' in window;
  $('#btn-play').disabled = !hasAV;
  $('#btn-asr').disabled = !state.audio || !!state.tap;
  $('#btn-tap').disabled = !state.audio || !!state.tap;
  $$('.exp').forEach((b) => {
    const k = b.dataset.exp;
    let ok = false;
    if (['youtube', 'vertical', 'shorts'].includes(k)) ok = hasAV && canVideo;
    else if (k === 'mp3') ok = !!(state.bytes && state.img && state.isMp3);
    else ok = !!state.lines;
    b.disabled = !ok || !!state.exporting;
  });
}

async function doExport(kind) {
  const status = $('#exp-status');
  const m = meta();
  const base = safeName(m.title);
  if (kind === 'lrc') { download(new Blob([C.toLRC(state.lines, m)], { type: 'text/plain' }), `${base}.lrc`); return; }
  if (kind === 'srt') { download(new Blob([C.toSRT(state.timeline)], { type: 'application/x-subrip' }), `${base}.srt`); return; }
  if (kind === 'mp3') {
    const cover = await squareCover(state.img);
    const out = writeID3(state.bytes, { title: m.title, artist: m.artist, lyrics: lyricsEl.value.trim(), cover });
    download(new Blob([out], { type: 'audio/mpeg' }), `${base}.mp3`);
    setStatus(status, `MP3 com a capa nova baixado (${mb(out.length)}).`, 'good');
    return;
  }
  if (!state.lines && state.parsed.lines.length && !confirm('A letra ainda não foi sincronizada. Exportar o vídeo sem letra?')) return;
  await document.fonts.load(`900 70px ${FONT}`);
  const isShort = kind === 'shorts';
  const t0 = isShort ? state.cut.start : 0;
  const t1 = isShort ? state.cut.end : state.duration;
  const name = `${base} - ${{ youtube: 'YouTube', vertical: 'vertical', shorts: 'Shorts' }[kind]}.mp4`;
  const ac = new AbortController();
  state.exporting = ac; updateButtons();
  const btn = $(`.exp[data-exp="${kind}"]`); btn.classList.add('busy');
  const started = performance.now();
  const show = (frac, fps) => {
    const left = fps > 0 ? ((1 - frac) * (t1 - t0) * 30) / fps : 0;
    setStatus(status, `<div class="row"><span>Gerando ${escapeHtml(name)} · ${Math.round(frac * 100)}%${left > 2 ? ` · falta ~${C.fmtClock(left)}` : ''}</span><span class="spacer"></span><button class="mini" id="btn-cancel">Cancelar</button></div><div class="bar"><i style="width:${(frac * 100).toFixed(1)}%"></i></div>`);
    $('#btn-cancel').onclick = () => ac.abort();
  };
  show(0, 0);
  try {
    const blob = await exportMp4({
      img: state.img, sceneOpts: sceneOpts(kind), timeline: state.timeline, audio: state.audio,
      t0, t1, fadeIn: isShort ? 0.8 : 0, fadeOut: isShort ? 3 : 0, onProgress: show, signal: ac.signal,
    });
    const url = download(blob, name);
    const secs = Math.round((performance.now() - started) / 1000);
    setStatus(status, `Pronto em ${C.fmtClock(secs)}: <a href="${url}" download="${escapeHtml(name)}">${escapeHtml(name)}</a> (${mb(blob.size)}).`, 'good');
  } catch (e) {
    if (e.name === 'AbortError') setStatus(status, 'Exportação cancelada.', '');
    else { console.error(e); setStatus(status, `Falha ao gerar o vídeo: ${escapeHtml(e.message || String(e))}`, 'bad'); }
  } finally {
    state.exporting = null; btn.classList.remove('busy'); updateButtons();
  }
}
$$('.exp').forEach((b) => b.addEventListener('click', () => doExport(b.dataset.exp)));

// ------------------------------------------------------------------ início

wireDrop($('#drop-audio'), $('#in-audio'), loadAudio);
wireDrop($('#drop-cover'), $('#in-cover'), (f) => setCover(f, f.name));
$('#btn-asr').addEventListener('click', runASR);
$('#btn-tap').addEventListener('click', startTap);
$('#btn-tap-mark').addEventListener('click', tapMark);
$('#btn-tap-undo').addEventListener('click', tapUndo);
$('#btn-tap-stop').addEventListener('click', tapFinish);

if (!('VideoEncoder' in window)) {
  const c = $('#compat');
  c.hidden = false;
  c.textContent = window.isSecureContext
    ? 'Este navegador não consegue gerar vídeo (falta WebCodecs). Use Chrome ou Edge atualizados no computador. Prévia, sincronização, MP3 e textos funcionam normalmente.'
    : 'Abra esta página por https (ou localhost) para gerar vídeos.';
}
document.fonts.load(`900 70px ${FONT}`).then(() => rebuildScene());
rebuildScene();
updateTexts();
updateButtons();

// ganchos para testes automatizados
window.__estudio = { state, loadAudio, setCover, reparse, doExport };
