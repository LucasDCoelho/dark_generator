import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { MusicNote01Icon, Image01Icon, AiMagicIcon, TouchInteraction01Icon, Alert02Icon } from '@hugeicons/core-free-icons';
import Stepper, { Step } from './bits/Stepper/Stepper.jsx';
import ClickSpark from './bits/ClickSpark/ClickSpark.jsx';
import SwipeToast from './bits/SwipeToast/SwipeToast.jsx';
import StarBorder from './bits/StarBorder/StarBorder.jsx';
import LatticeLoader from './bits/LatticeLoader/LatticeLoader.jsx';
import CountUp from './bits/CountUp/CountUp.jsx';
import Hero from './components/Hero.jsx';
import DropZone from './components/DropZone.jsx';
import TimingList from './components/TimingList.jsx';
import PreviewPanel from './components/PreviewPanel.jsx';
import ExportPanel from './components/ExportPanel.jsx';
import TextsPanel from './components/TextsPanel.jsx';
import * as C from './lib/core.js';
import { readID3, writeID3 } from './lib/id3.js';
import { FONT, exportMp4, squareCover } from './lib/render.js';
import { listen } from './lib/asr.js';
import { sessionKey, loadSession, saveSession } from './lib/session.js';

const EMPTY_SYNC = { heard: null, level: null, offset: 0, lines: null, stats: null };
const EMPTY_FIELDS = { theme: '', ai: '', tags: '', about: '', art: '', rights: '' };
const DEFAULT_OPTS = { zoom: true, showTitle: true, color: '#e8302a', lyricY: 0.54 };
const VIDEO_OK = typeof window !== 'undefined' && 'VideoEncoder' in window;
const mb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(n > 10485760 ? 0 : 1)} MB`);
const safeName = (s) => (s || 'clipe').replace(/[\\/:*?"<>|]+/g, '').trim() || 'clipe';

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  return url;
}

function fixOrder(lines) {
  lines.forEach((l, i) => { if (i && l.s < lines[i - 1].s) C.shiftLine(l, lines[i - 1].s - l.s + 0.05); });
  return lines;
}

export default function App() {
  const [file, setFile] = useState(null);
  const [duration, setDuration] = useState(0);
  const [cover, setCover] = useState(null);
  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [lyrics, setLyrics] = useState('');
  const [fields, setFields] = useState(EMPTY_FIELDS);
  const [opts, setOpts] = useState(DEFAULT_OPTS);
  const [sync, setSync] = useState(EMPTY_SYNC);
  const [cut, setCut] = useState(null);
  const [cutAuto, setCutAuto] = useState(true);
  const [layout, setLayout] = useState('youtube');
  const [model, setModel] = useState('Xenova/whisper-base');
  const [language, setLanguage] = useState('portuguese');
  const [asr, setAsr] = useState({ state: 'idle' });
  const [tap, setTap] = useState(null);
  const [exportsState, setExportsState] = useState({});
  const [busy, setBusy] = useState(null);
  const [toast, setToast] = useState(null);
  const [step, setStep] = useState(1);
  const [loadError, setLoadError] = useState('');

  const player = useRef(null);
  const bytes = useRef(null);
  const audioBuf = useRef(null);
  const abort = useRef(null);

  const parsed = useMemo(() => C.parseLyrics(lyrics), [lyrics]);
  const lines = sync.lines;
  const timeline = useMemo(() => (lines ? C.buildTimeline(lines) : []), [lines]);
  const chapters = useMemo(() => (lines ? C.buildChapters(lines, parsed.sections, duration) : []), [lines, parsed.sections, duration]);
  const texts = useMemo(() => C.buildTexts({
    meta: { title, artist, theme: fields.theme, about: fields.about, art: fields.art, aiTool: fields.ai, rights: fields.rights, hashtags: fields.tags },
    lines: lines || parsed.lines, sections: parsed.sections, chapters, cut: lines ? cut : null,
  }), [title, artist, fields, lines, parsed, chapters, cut]);

  const notify = useCallback((t, description = '') => setToast({ key: Date.now(), title: t, description }), []);

  // letra editada: realinha com o que a IA ouviu (ou invalida a sincronização no toque)
  useEffect(() => {
    setSync((s) => {
      const pl = parsed.lines;
      const same = s.lines && s.lines.length === pl.length && s.lines.every((l, i) => l.text === pl[i].text);
      if (same) return s.lines.every((l, i) => l.section === pl[i].section) ? s : { ...s, lines: s.lines.map((l, i) => ({ ...l, section: pl[i].section })) };
      if (s.heard && pl.length) {
        const r = C.alignLyrics(pl, s.heard);
        if (s.offset) r.lines.forEach((l) => C.shiftLine(l, s.offset));
        return { ...s, lines: r.lines, stats: r };
      }
      return s.lines ? { ...s, lines: null, stats: null } : s;
    });
  }, [parsed]);

  // corte do Shorts sugerido automaticamente até o usuário editar
  useEffect(() => {
    if (lines && cutAuto) setCut(C.suggestCut(lines, parsed.sections, duration));
    else if (!lines && duration) setCut((c) => c || { start: 0, end: Math.min(duration, 58) });
  }, [lines, cutAuto, parsed.sections, duration]);

  // sessão salva por música
  useEffect(() => {
    if (!file) return undefined;
    const t = setTimeout(() => saveSession(file.key, {
      title, artist, lyrics, fields, opts, cut, cutAuto,
      heard: sync.heard, level: sync.level, offset: sync.offset, lines: sync.lines,
    }), 600);
    return () => clearTimeout(t);
  }, [file, title, artist, lyrics, fields, opts, cut, cutAuto, sync]);

  // ---------------------------------------------------------------- arquivos

  const setCoverBlob = useCallback(async (blob, name) => {
    try {
      const img = await createImageBitmap(blob);
      setCover((old) => { if (old?.url) URL.revokeObjectURL(old.url); return { img, url: URL.createObjectURL(blob), name }; });
    } catch {
      notify('Não consegui abrir esta imagem', 'Tente um JPG, PNG ou WEBP.');
    }
  }, [notify]);

  const loadAudio = useCallback(async (f) => {
    setLoadError('');
    const buf = await f.arrayBuffer();
    const head = new Uint8Array(buf, 0, Math.min(3, buf.byteLength));
    const isMp3 = /\.mp3$/i.test(f.name) || f.type === 'audio/mpeg' || (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33);
    const tags = isMp3 ? readID3(buf) : {};
    const key = sessionKey(f);
    const rec = loadSession(key);
    let decoded;
    try {
      decoded = await new OfflineAudioContext(2, 48000, 48000).decodeAudioData(buf.slice(0));
    } catch (e) {
      setLoadError(`Não consegui ler este áudio (${e.message || e}). Tente um MP3 ou WAV.`);
      return;
    }
    bytes.current = buf; audioBuf.current = decoded;
    const switching = !!file;
    setTitle(rec?.title || tags.title || f.name.replace(/\.[^.]+$/, '').replace(/^[0-9a-f]{8}-/, '').replace(/_/g, ' '));
    setArtist(rec?.artist ?? tags.artist ?? '');
    setLyrics((cur) => rec?.lyrics ?? (tags.lyrics || (switching ? '' : cur)));
    setFields(rec?.fields ? { ...EMPTY_FIELDS, ...rec.fields } : (switching ? EMPTY_FIELDS : fields));
    setOpts(rec?.opts ? { ...DEFAULT_OPTS, ...rec.opts } : DEFAULT_OPTS);
    setSync(rec?.lines ? { heard: rec.heard, level: rec.level, offset: rec.offset || 0, lines: rec.lines, stats: null } : EMPTY_SYNC);
    setCut(rec?.cut || null); setCutAuto(rec ? rec.cutAuto !== false : true);
    setAsr(rec?.lines ? { state: 'done', tone: 'good', message: 'Sincronização anterior desta música restaurada.' } : { state: 'idle' });
    setExportsState({});
    setDuration(decoded.duration);
    setFile((old) => { if (old?.url) URL.revokeObjectURL(old.url); return { name: f.name, size: f.size, url: URL.createObjectURL(f), isMp3, key }; });
    if (!cover && tags.picture) setCoverBlob(new Blob([tags.picture.data], { type: tags.picture.mime }), 'capa do MP3');
    if (tags.lyrics || rec) notify('Música carregada', tags.lyrics ? 'Título, artista e letra vieram do próprio MP3.' : 'Sessão anterior desta música restaurada.');
  }, [file, fields, cover, setCoverBlob, notify]);

  // ---------------------------------------------------------------- sincronização

  const runAsr = async () => {
    if (!audioBuf.current || !parsed.lines.length) return;
    setAsr({ state: 'loading', startedAt: Date.now(), files: {} });
    try {
      const res = await listen({
        audio: audioBuf.current, lines: parsed.lines, duration, model, language,
        onProgress: (p) => setAsr((a) => ({ ...a, state: p.stage, files: p.files || a.files, note: p.note ?? a.note })),
      });
      const r = C.alignLyrics(parsed.lines, res.heard);
      setSync({ heard: res.heard, level: res.level, offset: 0, lines: r.lines, stats: r });
      setCutAuto(true);
      const pct = r.total ? r.matched / r.total : 0;
      setAsr({
        state: 'done', tone: pct < 0.5 ? 'bad' : 'good', matched: r.matched, total: r.total, fixed: res.fixed,
        message: pct < 0.5 ? 'A IA reconheceu pouco da letra: confira os tempos (▶) ou use "Sincronizar no toque".'
          : 'Confira ouvindo a prévia. Versos em amarelo tiveram poucas palavras reconhecidas.',
      });
      notify('Letra sincronizada', `${r.matched} de ${r.total} palavras encontradas na música.`);
    } catch (e) {
      setAsr({ state: 'error', tone: 'bad', message: `A IA falhou: ${e.message || e}. Verifique a conexão e tente de novo, ou use "Sincronizar no toque".` });
    }
  };

  const editLines = (fn, offsetDelta = 0) => setSync((s) => {
    if (!s.lines) return s;
    const ls = structuredClone(s.lines);
    fn(ls);
    return { ...s, lines: fixOrder(ls), offset: Math.round((s.offset + offsetDelta) * 10) / 10 };
  });

  // sincronização no toque
  const startTap = () => {
    if (!player.current || !parsed.lines.length) return;
    setTap({ marks: [] });
    player.current.currentTime = 0;
    player.current.play();
  };
  const finishTap = useCallback((marks) => {
    setTap(null);
    const pl = parsed.lines;
    if (!marks || marks.length < pl.length) { notify('Sincronização no toque cancelada'); return; }
    const ls = pl.map((l, i) => {
      const n = l.text.split(/\s+/).length;
      const e = Math.min(i + 1 < marks.length ? marks[i + 1] - 0.1 : marks[i] + 3, marks[i] + Math.max(1.2, n * 0.55));
      return { text: l.text, section: l.section, words: C.spreadWords(l.text, marks[i], Math.max(e, marks[i] + 0.4)) };
    });
    setSync({ heard: null, level: 'tap', offset: 0, lines: C.finalizeLines(ls), stats: null });
    setCutAuto(true);
    setAsr({ state: 'done', tone: 'good', message: 'Versos marcados. Ajuste fino com ▶ e −/+ se precisar.' });
  }, [parsed.lines, notify]);
  const tapMark = useCallback(() => setTap((t) => {
    if (!t) return t;
    const marks = [...t.marks, Math.max(0, (player.current?.currentTime || 0) - 0.12)];
    if (marks.length >= parsed.lines.length) { setTimeout(() => finishTap(marks), 0); return null; }
    return { marks };
  }), [parsed.lines.length, finishTap]);
  const tapUndo = useCallback(() => setTap((t) => {
    if (!t?.marks.length) return t;
    const marks = t.marks.slice(0, -1);
    if (player.current) player.current.currentTime = Math.max(0, t.marks[t.marks.length - 1] - 3);
    return { marks };
  }), []);
  useEffect(() => {
    if (!tap) return undefined;
    const onKey = (e) => {
      if (/INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      if (e.code === 'Space' || e.code === 'Enter') { e.preventDefault(); tapMark(); }
      else if (e.code === 'Backspace') { e.preventDefault(); tapUndo(); }
      else if (e.code === 'Escape') finishTap(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tap, tapMark, tapUndo, finishTap]);

  // ---------------------------------------------------------------- exportar

  const canExport = (x) => {
    if (x.video) return VIDEO_OK && !!(audioBuf.current && cover);
    if (x.kind === 'mp3') return !!(bytes.current && cover && file?.isMp3);
    return !!lines;
  };

  const doExport = async (kind) => {
    const base = safeName(title);
    const meta = { title, artist };
    const finish = (blob, name) => {
      const url = download(blob, name);
      setExportsState((s) => ({ ...s, [kind]: { status: 'done', url, name, size: blob.size } }));
      notify('Arquivo baixado', `${name} · ${mb(blob.size)}`);
    };
    if (kind === 'lrc') return finish(new Blob([C.toLRC(lines, meta)], { type: 'text/plain' }), `${base}.lrc`);
    if (kind === 'srt') return finish(new Blob([C.toSRT(timeline)], { type: 'application/x-subrip' }), `${base}.srt`);
    if (kind === 'mp3') {
      const coverJpg = await squareCover(cover.img);
      return finish(new Blob([writeID3(bytes.current, { title, artist, lyrics: lyrics.trim(), cover: coverJpg })], { type: 'audio/mpeg' }), `${base}.mp3`);
    }
    if (!lines && parsed.lines.length && !window.confirm('A letra ainda não foi sincronizada. Exportar o vídeo sem letra?')) return undefined;
    await document.fonts.load(`900 70px ${FONT}`);
    const isShort = kind === 'shorts';
    const t0 = isShort ? cut.start : 0, t1 = isShort ? cut.end : duration;
    const name = `${base} - ${{ youtube: 'YouTube', vertical: 'vertical', shorts: 'Shorts' }[kind]}.mp4`;
    const ac = new AbortController();
    abort.current = ac;
    setBusy(kind);
    const frames = Math.round((t1 - t0) * 30);
    setExportsState((s) => ({ ...s, [kind]: { status: 'running', frac: 0, fps: 0, frames } }));
    try {
      const blob = await exportMp4({
        img: cover.img, timeline, audio: audioBuf.current, t0, t1, fadeIn: isShort ? 0.8 : 0, fadeOut: isShort ? 3 : 0, signal: ac.signal,
        sceneOpts: { layout: kind, title, showTitle: opts.showTitle, zoom: opts.zoom, lyricY: opts.lyricY, color: opts.color },
        onProgress: (frac, fps) => setExportsState((s) => ({ ...s, [kind]: { status: 'running', frac, fps, frames } })),
      });
      finish(blob, name);
    } catch (e) {
      if (e.name === 'AbortError') setExportsState((s) => ({ ...s, [kind]: { status: 'idle' } }));
      else { console.error(e); setExportsState((s) => ({ ...s, [kind]: { status: 'failed', message: e.message || String(e) } })); }
    } finally {
      setBusy(null); abort.current = null;
    }
    return undefined;
  };

  // ---------------------------------------------------------------- etapas

  const working = asr.state === 'loading' || asr.state === 'transcribing';
  const canNext = { 1: !!(file && cover), 2: parsed.lines.length > 0, 3: !!lines, 4: true }[step];
  const nextHint = { 1: 'Escolha a música e a capa', 2: 'Cole a letra', 3: 'Sincronize a letra' }[step];
  const files = Object.values(asr.files || {});
  const dlTotal = files.reduce((a, f) => a + (f.total || 0), 0), dlGot = files.reduce((a, f) => a + (f.loaded || 0), 0);

  return (
    <ClickSpark sparkColor="#ff4d5e" sparkCount={8} sparkRadius={22} sparkSize={9} duration={420}>
      <div className="app">
        <Hero paused={!!busy || working} />
        {!VIDEO_OK && <div className="banner">Este navegador não consegue gerar vídeo (falta WebCodecs). Use Chrome ou Edge atualizados no computador. Prévia, sincronização, MP3 e textos funcionam normalmente.</div>}
        <main className="layout">
          <section className="flow">
            <Stepper step={step} onStepChange={setStep} onFinalStepCompleted={() => notify('Tudo pronto!', 'Exporte os vídeos no painel ao lado.')}
              backButtonText="Voltar" nextButtonText={canNext ? 'Continuar' : nextHint} completeButtonText="Concluir"
              nextButtonProps={{ disabled: !canNext }} accentColor="#d4213d" width="100%" radius={20} className="stepper-flow">
              <Step title="Música">
                <div className="step-body">
                  <h2 className="step-title">Música e capa</h2>
                  <div className="drops">
                    <DropZone accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac" icon={MusicNote01Icon} done={!!file}
                      title={file ? file.name : 'Escolha a música'} hint="MP3, WAV, M4A… O MP3 do Suno já traz letra e capa" onFile={loadAudio} />
                    <DropZone accept="image/*" icon={Image01Icon} done={!!cover} preview={cover?.url}
                      title={cover ? cover.name : 'Escolha a capa'} hint="JPG, PNG, WEBP: retrato funciona melhor" onFile={(f) => setCoverBlob(f, f.name)} />
                  </div>
                  {loadError && <p className="bad-text small">{loadError}</p>}
                  <div className="row2">
                    <label className="field">Título<input value={title} placeholder="Nome da música" onChange={(e) => setTitle(e.target.value)} /></label>
                    <label className="field">Artista<input value={artist} placeholder="Seu nome ou canal" onChange={(e) => setArtist(e.target.value)} /></label>
                  </div>
                </div>
              </Step>
              <Step title="Letra">
                <div className="step-body">
                  <h2 className="step-title">Letra</h2>
                  <p className="muted small">Uma linha por verso. Marcações como <code>[Verse 1]</code>, <code>[Chorus]</code> e <code>[Bridge]</code> viram capítulos do YouTube e guiam o corte do Shorts. Ecos entre parênteses no fim do verso aparecem como linha própria.</p>
                  <textarea className="lyrics" rows={14} spellCheck={false} value={lyrics} onChange={(e) => setLyrics(e.target.value)} placeholder={'[Verse 1]\nPrimeira linha da letra\n…'} />
                  <p className="muted small">{parsed.lines.length} versos · {parsed.sections.filter((s) => s.lines.length).length} seções</p>
                </div>
              </Step>
              <Step title="Sincronia">
                <div className="step-body">
                  <h2 className="step-title">Sincronizar a letra</h2>
                  <div className="sync-row">
                    <label className="field">Modelo
                      <select value={model} onChange={(e) => setModel(e.target.value)} disabled={working}>
                        <option value="Xenova/whisper-base">Rápido (~80 MB)</option>
                        <option value="Xenova/whisper-small">Mais preciso (~250 MB)</option>
                      </select>
                    </label>
                    <label className="field">Idioma
                      <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={working}>
                        <option value="portuguese">Português</option>
                        <option value="english">Inglês</option>
                        <option value="spanish">Espanhol</option>
                      </select>
                    </label>
                  </div>
                  <div className="sync-actions">
                    <StarBorder as="button" type="button" className="cta" color="#ff4d5e" duration={3.5} thickness={1.5} radius={12}
                      disabled={!audioBuf.current || working || !!tap} onClick={runAsr}>
                      <HugeiconsIcon icon={AiMagicIcon} size={18} /> Sincronizar com IA
                    </StarBorder>
                    <button type="button" className="ghost" disabled={!audioBuf.current || working || !!tap} onClick={startTap}>
                      <HugeiconsIcon icon={TouchInteraction01Icon} size={16} /> Sincronizar no toque
                    </button>
                  </div>
                  <p className="muted small">A IA (Whisper) ouve a música e encaixa cada palavra da sua letra no tempo certo. Na primeira vez baixa o modelo, que depois fica em cache. No toque: aperte <kbd>Espaço</kbd> no início de cada verso enquanto a música toca.</p>

                  {working && (
                    <div className="status">
                      <LatticeLoader status="working" label={asr.state === 'loading' ? 'Baixando o modelo de IA' : (asr.note || 'Ouvindo a música e encaixando a letra')} pattern="orbit" color="#ff4d5e" glow showTimer doneLabel="Pronto em" errorLabel="Falhou após" />
                      {asr.state === 'loading' && dlTotal > 0 && <div className="bar"><i style={{ width: `${(dlGot / dlTotal) * 100}%` }} /></div>}
                      <p className="muted small">{asr.state === 'loading' ? (dlTotal ? `${mb(dlGot)} de ${mb(dlTotal)}` : 'Conectando…') : 'Costuma levar de 1 a 3 minutos. Pode continuar mexendo na página.'}</p>
                    </div>
                  )}
                  {asr.state === 'done' && (
                    <div className={`status ${asr.tone}`}>
                      {asr.matched !== undefined && (
                        <p className="stat"><CountUp to={asr.matched} duration={1.2} className="stat-num" /> <span>de {asr.total} palavras da letra encontradas na música{asr.fixed ? ` · ${asr.fixed === 1 ? '1 trecho ouvido' : `${asr.fixed} trechos ouvidos`} de novo` : ''}</span></p>
                      )}
                      <p className="small">{asr.message}</p>
                    </div>
                  )}
                  {asr.state === 'error' && <div className="status bad"><HugeiconsIcon icon={Alert02Icon} size={16} /> <span className="small">{asr.message}</span></div>}

                  {tap && (
                    <div className="tap-box">
                      <div className="tap-now">{parsed.lines[tap.marks.length]?.text}</div>
                      <div className="muted small">{parsed.lines[tap.marks.length + 1] ? `depois: ${parsed.lines[tap.marks.length + 1].text}` : 'último verso'}</div>
                      <div className="tap-count mono">{tap.marks.length} / {parsed.lines.length}</div>
                      <div className="tap-btns">
                        <button type="button" className="primary big" onClick={tapMark}>Marcar verso (Espaço)</button>
                        <button type="button" className="ghost" onClick={tapUndo}>Voltar (⌫)</button>
                        <button type="button" className="ghost" onClick={() => finishTap(null)}>Parar</button>
                      </div>
                    </div>
                  )}

                  {lines && (
                    <div className="timing">
                      <div className="timing-head">
                        <strong>Tempos</strong>
                        <span className="muted small">{sync.heard ? 'pela IA' : 'no toque'}{sync.offset ? ` · ajuste ${sync.offset > 0 ? '+' : ''}${sync.offset.toFixed(1)}s` : ''}</span>
                        <span className="spacer" />
                        <span className="muted small">Ajuste geral</span>
                        <button type="button" className="ghost mini" onClick={() => editLines((ls) => ls.forEach((l) => C.shiftLine(l, -0.1)), -0.1)}>−0,1s</button>
                        <button type="button" className="ghost mini" onClick={() => editLines((ls) => ls.forEach((l) => C.shiftLine(l, 0.1)), 0.1)}>+0,1s</button>
                      </div>
                      <TimingList lines={lines} sections={parsed.sections} weakCheck={!!sync.heard} player={player}
                        onSeek={(t) => { player.current.currentTime = t; player.current.play(); }}
                        onShift={(i, d) => editLines((ls) => C.shiftLine(ls[i], d))}
                        onSet={(i, t) => editLines((ls) => C.shiftLine(ls[i], t - ls[i].s))} />
                    </div>
                  )}
                </div>
              </Step>
              <Step title="Textos">
                <div className="step-body">
                  <h2 className="step-title">Textos para publicar</h2>
                  <TextsPanel fields={fields} setFields={setFields} texts={texts} onCopied={(label) => notify('Copiado', label)} />
                </div>
              </Step>
            </Stepper>
          </section>

          <aside className="side">
            <PreviewPanel img={cover?.img} timeline={timeline} layout={layout} setLayout={setLayout} opts={opts} setOpts={setOpts}
              title={title} cut={cut} duration={duration} player={player} src={file?.url}
              onCut={(c) => { setCut(c); setCutAuto(false); }}
              onSuggestCut={() => { setCutAuto(true); if (lines) setCut(C.suggestCut(lines, parsed.sections, duration)); }} />
            <ExportPanel state={exportsState} busy={busy} canExport={canExport} videoSupported={VIDEO_OK}
              onExport={doExport} onCancel={() => abort.current?.abort()} />
          </aside>
        </main>
        <footer className="foot">
          Estúdio de Clipe · parte do Dark Generator · vídeo H.264/AAC com WebCodecs · sincronização com Whisper (transformers.js) · interface com componentes do <a href="https://reactbits.dev" target="_blank" rel="noreferrer">React Bits</a>
        </footer>
        {toast && <SwipeToast key={toast.key} title={toast.title} description={toast.description} background="#1c1c1e" fuseColor="#d4213d" duration={3200} onClose={() => setToast(null)} />}
      </div>
    </ClickSpark>
  );
}
