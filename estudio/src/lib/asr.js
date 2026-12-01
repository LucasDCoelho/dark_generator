// Sincronização com IA: Whisper num worker + 2ª passada nos trechos em que a IA não pegou a letra.
import * as C from './core.js';

let worker = null;
let pending = new Map();
let reqId = 0;
let listener = null;

function request(payload) {
  if (!worker) {
    worker = new Worker(new URL('asr-worker.js', document.baseURI), { type: 'module' });
    worker.onmessage = ({ data }) => {
      listener?.(data);
      // só "done" e "error" encerram um pedido; "status" também traz o id e não pode tirá-lo da fila
      if (data.type !== 'done' && data.type !== 'error') return;
      const p = data.id !== undefined && pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      if (data.type === 'done') p.resolve(data); else p.reject(new Error(data.message));
    };
    worker.onerror = (e) => {
      for (const p of pending.values()) p.reject(new Error(e.message || 'não foi possível carregar a IA'));
      pending = new Map();
      worker = null;
    };
  }
  const id = ++reqId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...payload, id }, [payload.audio.buffer]);
  });
}

export async function resample16k(buf) {
  const off = new OfflineAudioContext(1, Math.ceil(buf.duration * 16000), 16000);
  const src = off.createBufferSource();
  src.buffer = buf; src.connect(off.destination); src.start();
  return (await off.startRendering()).getChannelData(0);
}

/**
 * Ouve a música e devolve as palavras com tempo.
 * onProgress({stage: 'loading'|'transcribing', files, note})
 */
export async function listen({ audio, lines, duration, model, language, onProgress }) {
  const files = {};
  let lastTick = 0;
  listener = (data) => {
    if (data.type === 'download') {
      files[data.file] = data;
      // no máximo ~4 atualizações por segundo na tela
      const now = performance.now();
      if (now - lastTick > 250 || data.loaded === data.total) { lastTick = now; onProgress?.({ stage: 'loading', files: { ...files } }); }
    }
    else if (data.type === 'status') onProgress?.({ stage: data.stage });
  };
  try {
    const audio16 = await resample16k(audio);
    const first = await request({ audio: audio16.slice(), model, language });
    let heard = first.words;
    const gaps = C.unheardWindows(C.alignLyrics(lines, heard).lines, duration);
    let fixed = 0;
    for (const [n, g] of gaps.entries()) {
      onProgress?.({
        stage: 'transcribing',
        note: `Ouvindo de novo ${gaps.length > 1 ? `o trecho ${n + 1} de ${gaps.length}` : 'um trecho'} em que a IA não pegou a letra (${C.fmtClock(g.from)}–${C.fmtClock(g.to)})`,
      });
      const results = [];
      for (const win of C.subWindows(g.from, g.to)) {
        const slice = audio16.slice(Math.floor(win.s * 16000), Math.ceil(win.e * 16000));
        const r = await request({ audio: slice, model, language, offset: win.s });
        results.push({ win, words: r.words });
      }
      const candidate = heard.filter((w) => w.s < g.from || w.s >= g.to).concat(C.mergeWindowWords(results)).sort((x, y) => x.s - y.s);
      if (C.alignLyrics(lines, candidate).matched > C.alignLyrics(lines, heard).matched) { heard = candidate; fixed++; }
    }
    return { heard, level: first.level, fixed };
  } finally {
    listener = null;
  }
}
