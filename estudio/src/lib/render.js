// Desenho dos quadros (capa com zoom lento, letra karaokê, título) e exportação MP4 com WebCodecs (Mediabunny).
import { wordProgress } from './core.js';

export const FPS = 30;
export const FONT = "'Inter', 'Inter Display', 'Segoe UI', system-ui, sans-serif";

export const LAYOUTS = {
  youtube: { W: 1920, H: 1080, label: 'YouTube 16:9' },
  vertical: { W: 1080, H: 1920, label: 'Vertical 9:16' },
  shorts: { W: 1080, H: 1920, label: 'Shorts 9:16' },
};

function canvas(W, H) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(W, H);
  const c = document.createElement('canvas'); c.width = W; c.height = H; return c;
}

/** Fundo: a própria capa ampliada, desfocada e escurecida (desfoque por redução — funciona em todo navegador). */
function blurredBackground(img, W, H, darken) {
  const iw = img.width, ih = img.height;
  const s = Math.max(W / iw, H / ih);
  const small = canvas(Math.max(8, Math.round(W / 24)), Math.max(8, Math.round(H / 24)));
  const sc = small.getContext('2d');
  sc.imageSmoothingQuality = 'high';
  sc.drawImage(img, (W - iw * s) / 2 / 24, (H - ih * s) / 2 / 24, (iw * s) / 24, (ih * s) / 24);
  const mid = canvas(Math.round(W / 6), Math.round(H / 6));
  const mc = mid.getContext('2d');
  mc.imageSmoothingQuality = 'high';
  mc.drawImage(small, 0, 0, mid.width, mid.height);
  const bg = canvas(W, H);
  const c = bg.getContext('2d');
  c.imageSmoothingQuality = 'high';
  c.drawImage(mid, 0, 0, W, H);
  c.fillStyle = `rgba(0,0,0,${darken})`;
  c.fillRect(0, 0, W, H);
  return bg;
}

/**
 * Prepara a cena de um formato. opts: {layout, title, showTitle, zoom, lyricY (0..1, só vertical), color}
 */
export function makeScene(img, opts) {
  const layout = opts.layout === 'youtube' ? 'youtube' : 'vertical';
  const { W, H } = LAYOUTS[opts.layout];
  const ar = img.width / img.height;
  const sc = { ...opts, layoutKind: layout, W, H, img, cache: new Map() };
  if (layout === 'youtube') {
    let bw = 1080 * ar, bh = 1080;
    if (bw > 960) { bw = 960; bh = 960 / ar; }
    sc.box = { x: Math.max(60, (965 - bw) / 2), y: (1080 - bh) / 2, w: bw, h: bh };
    const left = sc.box.x + sc.box.w + 60, right = W - 80;
    sc.text = { cx: (left + right) / 2, maxW: right - left, cy: 540, size: 66, lineH: 80, stroke: 5 };
    sc.next = { cy: 700, size: 44, stroke: 3 };
    sc.titlePos = { cx: (left + right) / 2, cy: 165, size: 76, maxW: right - left };
    sc.bg = blurredBackground(img, W, H, 0.3);
  } else {
    let bw = 1080, bh = 1080 / ar;
    if (bh > 1620) { bh = 1620; bw = 1620 * ar; }
    const y = Math.max(0, (1920 - bh) / 2 - 60);
    sc.box = { x: (1080 - bw) / 2, y, w: bw, h: bh };
    sc.text = { cx: 540, maxW: 940, cy: (opts.lyricY ?? 0.54) * H, size: 70, lineH: 84, stroke: 5 };
    sc.next = null;
    sc.titlePos = { cx: 540, cy: Math.min(y + bh + 82, H - 128), size: 82, maxW: 1000 };
    sc.bg = blurredBackground(img, W, H, 0.25);
  }
  return sc;
}

function zoomRect(img, tLocal, enabled) {
  const z = enabled ? 1.06 - 0.06 * Math.cos((2 * Math.PI * tLocal) / 24) : 1;
  const sw = img.width / z, sh = img.height / z;
  return [(img.width - sw) / 2, (img.height - sh) * 0.7, sw, sh];
}

/** Quebra a linha em linhas visuais centralizadas; guarda posição de cada palavra. */
function layoutLine(ctx, sc, line, spec, key) {
  const k = key + '|' + line.text;
  let lay = sc.cache.get(k);
  if (lay) return lay;
  ctx.font = `900 ${spec.size}px ${FONT}`;
  const space = ctx.measureText(' ').width;
  const words = line.words ? line.words.map((w) => w.w) : line.text.split(/\s+/);
  const widths = words.map((w) => ctx.measureText(w).width);
  const rows = [];
  let row = { idx: [], w: 0 };
  words.forEach((w, i) => {
    const add = (row.idx.length ? space : 0) + widths[i];
    if (row.idx.length && row.w + add > (spec.maxW ?? sc.text.maxW)) { rows.push(row); row = { idx: [], w: 0 }; }
    row.idx.push(i); row.w += (row.idx.length > 1 ? space : 0) + widths[i];
  });
  if (row.idx.length) rows.push(row);
  for (const r of rows) {
    r.text = r.idx.map((i) => words[i]).join(' ');
    let x = 0;
    r.pos = r.idx.map((i, n) => { const p = { i, x, w: widths[i] }; x += widths[i] + space; return p; });
  }
  lay = { rows };
  sc.cache.set(k, lay);
  return lay;
}

function drawLyric(ctx, sc, ev, t, alpha) {
  const spec = sc.text;
  const lay = layoutLine(ctx, sc, ev.line, spec, 'cur');
  ctx.font = `900 ${spec.size}px ${FONT}`;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.lineJoin = 'round';
  const n = lay.rows.length;
  lay.rows.forEach((r, ri) => {
    const y = spec.cy + (ri - (n - 1) / 2) * spec.lineH;
    const x0 = spec.cx - r.w / 2;
    ctx.globalAlpha = alpha;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowOffsetX = 3; ctx.shadowOffsetY = 3;
    ctx.strokeStyle = '#000'; ctx.lineWidth = spec.stroke * 2;
    ctx.strokeText(r.text, x0, y);
    ctx.restore();
    ctx.fillStyle = '#fff';
    ctx.fillText(r.text, x0, y);
    // parte já cantada
    let hx = 0;
    for (const p of r.pos) {
      const prog = wordProgress(ev.line, p.i, t);
      if (prog <= 0) break;
      hx = p.x + p.w * prog;
      if (prog < 1) break;
    }
    if (hx > 0) {
      ctx.save();
      ctx.beginPath(); ctx.rect(x0 - 4, y - spec.lineH, hx + 4, spec.lineH * 2); ctx.clip();
      ctx.fillStyle = sc.color || '#e8302a';
      ctx.fillText(r.text, x0, y);
      ctx.restore();
    }
  });
  ctx.globalAlpha = 1;
}

function drawNext(ctx, sc, line, alpha) {
  const spec = { ...sc.next, cx: sc.text.cx, maxW: sc.text.maxW };
  const lay = layoutLine(ctx, sc, line, spec, 'next');
  ctx.font = `900 ${spec.size}px ${FONT}`;
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.lineJoin = 'round';
  lay.rows.forEach((r, ri) => {
    const y = spec.cy + ri * spec.size * 1.2;
    const x0 = spec.cx - r.w / 2;
    ctx.globalAlpha = alpha * 0.6;
    ctx.strokeStyle = '#000'; ctx.lineWidth = spec.stroke * 2; ctx.strokeText(r.text, x0, y);
    ctx.globalAlpha = alpha * 0.7;
    ctx.fillStyle = '#fff'; ctx.fillText(r.text, x0, y);
  });
  ctx.globalAlpha = 1;
}

function drawTitle(ctx, sc) {
  const p = sc.titlePos;
  const text = (sc.title || '').toUpperCase();
  if (!text) return;
  let size = p.size;
  ctx.font = `900 ${size}px ${FONT}`;
  ctx.letterSpacing = '2px';
  const w = ctx.measureText(text).width;
  if (w > p.maxW) { size = Math.floor((size * p.maxW) / w); ctx.font = `900 ${size}px ${FONT}`; }
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  ctx.strokeStyle = '#000'; ctx.lineWidth = 10; ctx.strokeText(text, p.cx, p.cy);
  ctx.fillStyle = sc.color || '#e8302a'; ctx.fillText(text, p.cx, p.cy);
  ctx.letterSpacing = '0px';
}

/**
 * Desenha um quadro. t = tempo na música; tLocal = tempo desde o início do vídeo (zoom e fades).
 * timeline = buildTimeline(lines).
 */
export function drawFrame(ctx, sc, timeline, t, tLocal = t) {
  ctx.drawImage(sc.bg, 0, 0);
  const [sx, sy, sw, sh] = zoomRect(sc.img, tLocal, sc.zoom !== false);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sc.img, sx, sy, sw, sh, sc.box.x, sc.box.y, sc.box.w, sc.box.h);
  if (sc.showTitle !== false) drawTitle(ctx, sc);
  for (const ev of timeline) {
    if (t < ev.start || t >= ev.end) continue;
    const a = Math.min(1, (t - ev.start) / 0.18, (ev.end - t) / 0.22);
    drawLyric(ctx, sc, ev, t, Math.max(0, a));
    if (sc.next && ev.next) drawNext(ctx, sc, ev.next, Math.min(1, (t - ev.start) / 0.18));
  }
}

/** Recorta o áudio [t0, t1] com fade-in/out e devolve um AudioBuffer novo. */
export function sliceAudio(buf, t0, t1, fadeIn = 0, fadeOut = 0) {
  const sr = buf.sampleRate;
  const a = Math.max(0, Math.round(t0 * sr)), b = Math.min(buf.length, Math.round(t1 * sr));
  const len = Math.max(1, b - a);
  const out = new AudioBuffer({ length: len, sampleRate: sr, numberOfChannels: buf.numberOfChannels });
  const fi = Math.round(fadeIn * sr), fo = Math.round(fadeOut * sr);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const src = buf.getChannelData(c).subarray(a, b);
    const dst = new Float32Array(len);
    dst.set(src);
    for (let i = 0; i < fi && i < len; i++) dst[i] *= i / fi;
    for (let i = 0; i < fo && i < len; i++) dst[len - 1 - i] *= i / fo;
    out.copyToChannel(dst, c);
  }
  return out;
}

/**
 * Renderiza e devolve um Blob MP4 (H.264 + AAC).
 * {img, sceneOpts, timeline, audio: AudioBuffer, t0, t1, fadeIn, fadeOut, onProgress(frac, fps), signal}
 */
export async function exportMp4({ img, sceneOpts, timeline, audio, t0, t1, fadeIn = 0, fadeOut = 0, onProgress, signal }) {
  const MB = await import('mediabunny');
  if (!(await MB.canEncodeAudio('aac'))) {
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
  }
  const sc = makeScene(img, sceneOpts);
  const cv = canvas(sc.W, sc.H);
  const ctx = cv.getContext('2d', { alpha: false });
  const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new MB.BufferTarget() });
  const video = new MB.CanvasSource(cv, { codec: 'avc', bitrate: MB.QUALITY_HIGH, keyFrameInterval: 2 });
  const sound = new MB.AudioBufferSource({ codec: 'aac', bitrate: 192000 });
  output.addVideoTrack(video, { frameRate: FPS });
  output.addAudioTrack(sound);
  await output.start();
  const clip = sliceAudio(audio, t0, t1, fadeIn, fadeOut);
  // áudio em blocos de 10s para não segurar tudo de uma vez no codificador
  const step = clip.sampleRate * 10;
  for (let o = 0; o < clip.length; o += step) {
    const n = Math.min(step, clip.length - o);
    const part = new AudioBuffer({ length: n, sampleRate: clip.sampleRate, numberOfChannels: clip.numberOfChannels });
    for (let c = 0; c < clip.numberOfChannels; c++) part.copyToChannel(clip.getChannelData(c).subarray(o, o + n), c);
    await sound.add(part);
  }
  const frames = Math.round((t1 - t0) * FPS);
  const started = performance.now();
  for (let i = 0; i < frames; i++) {
    if (signal?.aborted) { await output.cancel(); throw new DOMException('Cancelado', 'AbortError'); }
    const tl = i / FPS;
    drawFrame(ctx, sc, timeline, t0 + tl, tl);
    await video.add(tl, 1 / FPS);
    if (i % 15 === 0 && onProgress) onProgress(i / frames, (i + 1) / ((performance.now() - started) / 1000));
  }
  await output.finalize();
  onProgress?.(1, 0);
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

/** Capa quadrada (fundo desfocado + imagem inteira) em JPEG, para embutir no MP3. */
export async function squareCover(img, size = 1400) {
  const bg = blurredBackground(img, size, size, 0.12);
  const cv = canvas(size, size);
  const c = cv.getContext('2d');
  c.drawImage(bg, 0, 0);
  const s = Math.min(size / img.width, size / img.height);
  c.imageSmoothingQuality = 'high';
  c.drawImage(img, (size - img.width * s) / 2, (size - img.height * s) / 2, img.width * s, img.height * s);
  const blob = cv.convertToBlob ? await cv.convertToBlob({ type: 'image/jpeg', quality: 0.92 })
    : await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.92));
  return new Uint8Array(await blob.arrayBuffer());
}
