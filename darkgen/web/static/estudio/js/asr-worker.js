// Worker: transcreve a música com Whisper (transformers.js) e devolve palavras com tempo.
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';

env.allowLocalModels = false;

// O Whisper no navegador marca as palavras ~0,5s depois do canto (medido contra faster-whisper small).
const CALIBRATION = 0.5;

let asr = null;
let loaded = '';

self.onmessage = async ({ data }) => {
  const { id, audio, model, language, offset = 0 } = data;
  try {
    if (!asr || loaded !== model) {
      self.postMessage({ type: 'status', stage: 'loading' });
      asr = await pipeline('automatic-speech-recognition', model, {
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (p) => {
          if (p.status === 'progress') self.postMessage({ type: 'download', file: p.file, loaded: p.loaded, total: p.total });
        },
      });
      loaded = model;
    }
    self.postMessage({ type: 'status', stage: 'transcribing', id });
    const opts = { language, task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 };
    let out, level = 'word';
    try {
      out = await asr(audio, { ...opts, return_timestamps: 'word' });
    } catch (err) {
      // modelo sem atenção cruzada exportada: cai para tempos por trecho e distribui as palavras
      level = 'segment';
      out = await asr(audio, { ...opts, return_timestamps: true });
    }
    const words = [];
    for (const c of out.chunks || []) {
      const s = c.timestamp[0] ?? 0;
      const e = c.timestamp[1] ?? s + 0.4;
      if (level === 'word') {
        words.push({ w: c.text.trim(), s: Math.max(0, offset + s - CALIBRATION), e: Math.max(0, offset + e - CALIBRATION) });
      } else {
        const ws = c.text.trim().split(/\s+/).filter(Boolean);
        ws.forEach((w, k) => words.push({ w, s: offset + s + ((e - s) * k) / ws.length, e: offset + s + ((e - s) * (k + 1)) / ws.length }));
      }
    }
    self.postMessage({ type: 'done', id, words, level, text: out.text });
  } catch (err) {
    self.postMessage({ type: 'error', id, message: String(err?.message || err) });
  }
};
