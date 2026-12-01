// Testes da lógica do Estúdio de Clipe (darkgen/web/static/estudio/js). Rode com: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../darkgen/web/static/estudio/js/core.js';
import { readID3, writeID3 } from '../darkgen/web/static/estudio/js/id3.js';

const LYRICS = `[Intro]
[Verse 1]
Olha bem pra mim, vê se aprende a enxergar
Eu não vim aqui pra ser só mais uma a tentar
[Chorus]
EU NÃO VOU DESISTIR, NÃO VOU ME ENTREGAR!
Olha pra mim! (Olha pra mim!)
[Bridge]
Nove sombras descem sob o céu carmesim...
[Final Chorus]
Eu sobrevivi até o fim!`;

/** Palavras "ouvidas" simuladas: cada verso começa em `starts[i]`, 0,4s por palavra, com alguns erros de escuta. */
function fakeHeard(lines, starts, typos = {}) {
  const out = [];
  lines.forEach((l, i) => l.text.split(/\s+/).forEach((w, k) => {
    out.push({ w: typos[w] ?? w, s: starts[i] + k * 0.4, e: starts[i] + k * 0.4 + 0.35 });
  }));
  return out;
}

test('parseLyrics traduz seções e separa o eco entre parênteses', () => {
  const { lines, sections } = C.parseLyrics(LYRICS);
  assert.deepEqual(sections.map((s) => s.name), ['Intro', 'Verso 1', 'Refrão', 'Ponte', 'Refrão final']);
  assert.equal(lines.length, 7);
  assert.equal(lines[3].text, 'Olha pra mim!');
  assert.equal(lines[4].text, '(Olha pra mim!)');
  assert.equal(lines[4].section, 2);
});

test('alignLyrics casa palavras com erros de escuta e interpola as que faltam', () => {
  const { lines } = C.parseLyrics(LYRICS);
  const starts = [12, 18, 64, 78, 80, 182, 228];
  const heard = fakeHeard(lines, starts, { enxergar: 'enxergá', tentar: 'tenta', carmesim: 'carmesin' })
    .filter((h) => h.w !== 'sombras'); // palavra que a IA não ouviu
  const r = C.alignLyrics(lines, heard);
  assert.ok(r.matched >= r.total - 2, `casou ${r.matched}/${r.total}`);
  r.lines.forEach((l, i) => assert.ok(Math.abs(l.s - starts[i]) < 0.05, `${l.text}: ${l.s} vs ${starts[i]}`));
  const sombras = r.lines[5].words.find((w) => w.w === 'sombras');
  assert.equal(sombras.ok, false);
  assert.ok(sombras.s > 182 && sombras.s < 183.5);
});

test('linha do tempo, karaokê e capítulos seguem as regras do YouTube', () => {
  const { lines, sections } = C.parseLyrics(LYRICS);
  const starts = [12, 18, 64, 78, 80, 182, 228];
  const synced = C.alignLyrics(lines, fakeHeard(lines, starts)).lines;
  const tl = C.buildTimeline(synced);
  tl.forEach((ev, i) => { if (tl[i + 1]) assert.ok(ev.end <= tl[i + 1].start + 1e-9); });
  assert.equal(C.wordProgress(synced[0], 0, 11), 0);
  assert.equal(C.wordProgress(synced[0], 0, 13), 1);
  const ch = C.buildChapters(synced, sections, 260);
  assert.equal(ch[0].t, 0);
  ch.slice(1).forEach((c, i) => assert.ok(c.t - ch[i].t >= 10));
  assert.ok(ch.some((c) => c.name === 'Instrumental'));
  assert.equal(ch[ch.length - 1].name, 'Outro');
});

test('suggestCut pega a seção antes do refrão final e fica abaixo de 1 min', () => {
  const lyr = `[Verse]\na b c\n[Bridge]\nd e f\ng h i\n[Final Chorus]\nj k l\nm n o`;
  const { lines, sections } = C.parseLyrics(lyr);
  const synced = C.alignLyrics(lines, fakeHeard(lines, [10, 100, 110, 125, 140])).lines;
  const cut = C.suggestCut(synced, sections, 200);
  assert.ok(cut.start < 100 && cut.start > 98);
  assert.ok(cut.end > 140 && cut.end - cut.start <= 62);
});

test('textos: título até 100 caracteres, capítulos e letra na descrição', () => {
  const { lines, sections } = C.parseLyrics(LYRICS);
  const synced = C.alignLyrics(lines, fakeHeard(lines, [12, 18, 64, 78, 80, 182, 228])).lines;
  const tx = C.buildTexts({
    meta: { title: 'Cicatriz Vermelha', artist: 'artista', theme: 'Tema', hashtags: 'Um, Dois, Tres, Quatro' },
    lines: synced, sections, chapters: C.buildChapters(synced, sections, 260), cut: { start: 180, end: 235 },
  });
  assert.ok([...tx.ytTitle].length <= 100 && [...tx.shortsTitle].length <= 100);
  assert.match(tx.ytDesc, /0:00 Intro/);
  assert.match(tx.ytDesc, /Olha pra mim! \(Olha pra mim!\)/);
  assert.match(tx.shortsTitle, /^Nove sombras descem sob o céu carmesim…/);
  assert.match(tx.shortsDesc, /\[Ponte\]/);
  assert.doesNotMatch(tx.shortsDesc, /Verso 1/);
});

test('LRC e SRT', () => {
  const { lines } = C.parseLyrics('[Verse]\nolá mundo\noutra linha');
  const synced = C.alignLyrics(lines, fakeHeard(lines, [61.5, 70])).lines;
  assert.match(C.toLRC(synced, { title: 'T' }), /\[01:01\.50\]olá mundo/);
  assert.match(C.toSRT(C.buildTimeline(synced)), /00:01:01,200 --> 00:01:03,450\nolá mundo/);
});

test('ID3: lê e regrava título, artista, letra e capa preservando o áudio', () => {
  const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 1, 2, 3, 4]);
  const first = writeID3(audio.buffer, { title: 'Canção ç', artist: 'Eu', lyrics: '[Verse]\nlinha', cover: new Uint8Array([0xff, 0xd8, 9, 9]) });
  const t = readID3(first.buffer);
  assert.equal(t.title, 'Canção ç');
  assert.equal(t.artist, 'Eu');
  assert.equal(t.lyrics, '[Verse]\nlinha');
  assert.deepEqual([...t.picture.data], [0xff, 0xd8, 9, 9]);
  const second = writeID3(first.buffer, { title: 'Outra' });
  assert.deepEqual([...second.subarray(second.length - audio.length)], [...audio]);
  assert.equal(readID3(second.buffer).title, 'Outra');
});

test('unheardWindows acha versos que a IA não ouviu e subWindows/mergeWindowWords remontam o trecho', () => {
  const { lines } = C.parseLyrics(LYRICS);
  const starts = [12, 18, 64, 78, 80, 182, 228];
  // a IA não ouviu os dois primeiros versos (intro longa)
  const heard = fakeHeard(lines, starts).filter((h) => h.s >= 60);
  const r = C.alignLyrics(lines, heard);
  const gaps = C.unheardWindows(r.lines, 260);
  assert.equal(gaps.length, 1);
  assert.deepEqual(gaps[0].lines, [0, 1]);
  assert.equal(gaps[0].from, 0);
  assert.ok(gaps[0].to > 64 && gaps[0].to < 66, `to=${gaps[0].to}`);
  const wins = C.subWindows(0, 30);
  assert.equal(wins[0].s, 0);
  assert.ok(wins.every((w, i) => i === 0 || w.s < wins[i - 1].e)); // sobrepostas
  assert.equal(wins[wins.length - 1].e, 30);
  // a mesma palavra ouvida em duas janelas sobrepostas entra uma vez só
  const merged = C.mergeWindowWords([
    { win: { s: 0, e: 12 }, words: [{ w: 'a', s: 3 }, { w: 'b', s: 10 }] },
    { win: { s: 9, e: 21 }, words: [{ w: 'b', s: 10.05 }, { w: 'c', s: 15 }] },
  ]);
  assert.deepEqual(merged.map((w) => w.w), ['a', 'b', 'c']);
});
