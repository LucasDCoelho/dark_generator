// Leitura e escrita de tags ID3v2 (título, artista, letra e capa) — o suficiente para MP3 do Suno e afins.

const syncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
const be32 = (b, o) => ((b[o] << 24) >>> 0) + (b[o + 1] << 16) + (b[o + 2] << 8) + b[o + 3];

function decodeText(bytes, enc) {
  if (enc === 0) return new TextDecoder('latin1').decode(bytes);
  if (enc === 3) return new TextDecoder('utf-8').decode(bytes);
  if (enc === 2) return new TextDecoder('utf-16be').decode(bytes);
  // enc 1: UTF-16 com BOM
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  return new TextDecoder('utf-16le').decode(bytes);
}

/** Posição do fim de uma string terminada em zero (1 ou 2 bytes conforme a codificação). */
function termEnd(b, start, enc) {
  if (enc === 1 || enc === 2) {
    for (let i = start; i + 1 < b.length; i += 2) if (b[i] === 0 && b[i + 1] === 0) return [i, i + 2];
  } else {
    for (let i = start; i < b.length; i++) if (b[i] === 0) return [i, i + 1];
  }
  return [b.length, b.length];
}

const clean = (s) => s.replace(/\u0000+$/g, '').replace(/^﻿/, '').trim();

/** Lê a tag ID3v2 do início do arquivo. Retorna {title, artist, lyrics, picture:{mime,data}, tagSize}. */
export function readID3(buffer) {
  const b = new Uint8Array(buffer);
  const out = { tagSize: 0 };
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return out;
  const ver = b[3], flags = b[5];
  const size = syncsafe(b, 6);
  out.tagSize = 10 + size + (flags & 0x10 ? 10 : 0);
  let p = 10;
  if (flags & 0x40) p += ver === 4 ? syncsafe(b, p) : be32(b, p) + 4; // cabeçalho estendido
  const end = Math.min(10 + size, b.length);
  while (p + 10 <= end) {
    const id = String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const fsize = ver === 4 ? syncsafe(b, p + 4) : be32(b, p + 4);
    const data = b.subarray(p + 10, p + 10 + fsize);
    p += 10 + fsize;
    if (!fsize) continue;
    try {
      const enc = data[0];
      if (id === 'TIT2') out.title = clean(decodeText(data.subarray(1), enc));
      else if (id === 'TPE1') out.artist = clean(decodeText(data.subarray(1), enc));
      else if (id === 'USLT' && !out.lyrics) {
        const [, descEnd] = termEnd(data, 4, enc);
        out.lyrics = clean(decodeText(data.subarray(descEnd), enc)).replace(/\r\n?/g, '\n');
      } else if (id === 'APIC' && !out.picture) {
        const [mimeEnd, afterMime] = termEnd(data, 1, 0);
        const mime = new TextDecoder('latin1').decode(data.subarray(1, mimeEnd)) || 'image/jpeg';
        const [, afterDesc] = termEnd(data, afterMime + 1, enc);
        out.picture = { mime: mime.includes('/') ? mime : `image/${mime.toLowerCase()}`, data: data.slice(afterDesc) };
      }
    } catch (e) { /* frame inválido: ignora */ }
  }
  return out;
}

function utf16Frame(id, payload) {
  const head = new Uint8Array(10);
  head.set([...id].map((c) => c.charCodeAt(0)));
  const n = payload.length;
  head.set([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255], 4);
  return concat([head, payload]);
}

function utf16(s) {
  const out = new Uint8Array(2 + s.length * 2);
  out[0] = 0xff; out[1] = 0xfe;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[2 + i * 2] = c & 255; out[3 + i * 2] = c >> 8; }
  return out;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

/** Gera um MP3 novo com tag ID3v2.3 (título, artista, letra e capa JPEG), mantendo o áudio original. */
export function writeID3(buffer, { title, artist, lyrics, cover }) {
  const b = new Uint8Array(buffer);
  const { tagSize } = readID3(buffer);
  const audio = b.subarray(tagSize);
  const frames = [];
  if (title) frames.push(utf16Frame('TIT2', concat([Uint8Array.of(1), utf16(title)])));
  if (artist) frames.push(utf16Frame('TPE1', concat([Uint8Array.of(1), utf16(artist)])));
  if (lyrics) frames.push(utf16Frame('USLT', concat([Uint8Array.of(1), new TextEncoder().encode('por'), utf16(''), Uint8Array.of(0, 0), utf16(lyrics)])));
  if (cover) {
    const mime = new TextEncoder().encode('image/jpeg');
    frames.push(utf16Frame('APIC', concat([Uint8Array.of(0), mime, Uint8Array.of(0, 3), new TextEncoder().encode('Cover'), Uint8Array.of(0), cover])));
  }
  const body = concat(frames);
  const padding = 1024;
  const size = body.length + padding;
  const header = Uint8Array.of(0x49, 0x44, 0x33, 3, 0, 0, (size >> 21) & 127, (size >> 14) & 127, (size >> 7) & 127, size & 127);
  return concat([header, body, new Uint8Array(padding), audio]);
}
