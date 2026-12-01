import { useCallback, useEffect, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { ArrowUp01Icon, ArrowDown01Icon, Scissor01Icon, Video01Icon } from '@hugeicons/core-free-icons';
import SpotlightCard from '../bits/SpotlightCard/SpotlightCard.jsx';
import SquishSwitch from '../bits/SquishSwitch/SquishSwitch.jsx';
import ElasticSlider from '../bits/ElasticSlider/ElasticSlider.jsx';
import { LAYOUTS, FONT, makeScene, drawFrame } from '../lib/render.js';
import * as C from '../lib/core.js';

const TABS = [['youtube', 'YouTube 16:9'], ['vertical', 'Vertical 9:16'], ['shorts', 'Shorts']];

function ClockField({ label, value, onCommit }) {
  const fmt = (v) => C.fmtClock(v, true).replace(/(\.\d)\d$/, '$1');
  const [text, setText] = useState(fmt(value));
  useEffect(() => setText(fmt(value)), [value]);
  const commit = () => {
    const parts = text.trim().replace(',', '.').split(':').map(Number);
    const t = parts.some(isNaN) ? NaN : parts.reduce((a, p) => a * 60 + p, 0);
    if (isNaN(t)) setText(fmt(value)); else onCommit(t);
  };
  return (
    <label className="inline">{label}
      <input className="mono cut-input" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
    </label>
  );
}

export default function PreviewPanel({ img, timeline, layout, setLayout, opts, setOpts, title, cut, onCut, onSuggestCut, player, src, duration }) {
  const canvas = useRef(null);
  const scene = useRef(null);
  const live = useRef({});
  live.current = { timeline, layout, cut, duration };
  const [fontsReady, setFontsReady] = useState(false);

  useEffect(() => { document.fonts.load(`900 70px ${FONT}`).finally(() => setFontsReady(true)); }, []);

  const draw = useCallback(() => {
    const c = canvas.current, sc = scene.current;
    const { timeline: tl, layout: lay, cut: ct } = live.current;
    const t = player.current?.currentTime || 0;
    if (!c || !sc) return;
    const local = lay === 'shorts' && ct ? t - ct.start : t;
    drawFrame(c.getContext('2d'), sc, tl, t, Math.max(0, local));
  }, [player]);

  useEffect(() => {
    const c = canvas.current;
    const L = LAYOUTS[layout];
    if (c.width !== L.W || c.height !== L.H) { c.width = L.W; c.height = L.H; }
    scene.current = img ? makeScene(img, { layout, title, showTitle: opts.showTitle, zoom: opts.zoom, lyricY: opts.lyricY, color: opts.color }) : null;
    draw();
  }, [img, layout, title, opts, fontsReady, draw]);

  useEffect(() => { draw(); }, [timeline, cut, draw]);

  useEffect(() => {
    const el = player.current;
    if (!el) return undefined;
    let raf = 0;
    const loop = () => {
      const { layout: lay, cut: ct } = live.current;
      if (lay === 'shorts' && ct && el.currentTime >= ct.end) el.pause();
      draw();
      if (!el.paused) raf = requestAnimationFrame(loop);
    };
    const onPlay = () => {
      // no Shorts, tocar fora do trecho volta para o início do corte
      const { layout: lay, cut: ct } = live.current;
      if (lay === 'shorts' && ct && (el.currentTime < ct.start || el.currentTime >= ct.end - 0.2)) el.currentTime = ct.start;
      cancelAnimationFrame(raf); loop();
    };
    const onPause = () => draw();
    el.addEventListener('play', onPlay); el.addEventListener('pause', onPause); el.addEventListener('seeked', draw);
    return () => { cancelAnimationFrame(raf); el.removeEventListener('play', onPlay); el.removeEventListener('pause', onPause); el.removeEventListener('seeked', draw); };
  }, [player, draw]);

  const pickLayout = (k) => {
    setLayout(k);
    const el = player.current;
    if (k === 'shorts' && cut && el && el.paused) el.currentTime = cut.start + 4;
  };
  const len = cut ? cut.end - cut.start : 0;

  return (
    <SpotlightCard className="panel" spotlightColor="rgba(255, 77, 94, 0.22)" intensity={0.18} spotlightSize={420}>
      <h2 className="panel-title"><span className="n"><HugeiconsIcon icon={Video01Icon} size={13} /></span>Prévia</h2>
      <div className="seg" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={layout === k} className={layout === k ? 'on' : ''} onClick={() => pickLayout(k)}>{label}</button>
        ))}
      </div>
      <div className={`stage stage-${layout === 'youtube' ? 'h' : 'v'}`}>
        <canvas ref={canvas} width="1920" height="1080" />
        {!img && <div className="stage-empty">Escolha a música e a capa para ver a prévia</div>}
      </div>
      <audio ref={player} controls src={src} className="player" hidden={!src} />
      <div className="opts">
        <SquishSwitch checked={opts.zoom} onChange={(v) => setOpts((o) => ({ ...o, zoom: v }))} label="Zoom lento" trackOnColor="#d4213d" width={46} height={26} />
        <SquishSwitch checked={opts.showTitle} onChange={(v) => setOpts((o) => ({ ...o, showTitle: v }))} label="Título" trackOnColor="#d4213d" width={46} height={26} />
        <label className="inline color">Cor<input type="color" value={opts.color} onChange={(e) => setOpts((o) => ({ ...o, color: e.target.value }))} /></label>
      </div>
      {layout !== 'youtube' && (
        <div className="slider-row">
          <span className="muted small">Altura da letra</span>
          <div className="slider-wrap">
            <ElasticSlider value={Math.round(opts.lyricY * 100)} startingValue={20} maxValue={85} isStepped stepSize={1}
              onChange={(v) => setOpts((o) => ({ ...o, lyricY: v / 100 }))}
              leftIcon={<HugeiconsIcon icon={ArrowUp01Icon} size={16} />} rightIcon={<HugeiconsIcon icon={ArrowDown01Icon} size={16} />}
              formatValue={(v) => `${v}%`} rangeColor="#d4213d" />
          </div>
        </div>
      )}
      {layout === 'shorts' && cut && (
        <div className="cut">
          <strong className="cut-title"><HugeiconsIcon icon={Scissor01Icon} size={15} />Corte do Shorts</strong>
          <ClockField label="Início" value={cut.start} onCommit={(t) => onCut({ start: Math.max(0, t), end: cut.end })} />
          <ClockField label="Fim" value={cut.end} onCommit={(t) => onCut({ start: cut.start, end: Math.min(t, duration || t) })} />
          <span className={`muted small${len > 180 ? ' warn-text' : ''}`}>{len.toFixed(1)}s{len > 180 ? ' · passa de 3 min!' : ''}</span>
          <button type="button" className="ghost mini" onClick={onSuggestCut}>Sugerir</button>
        </div>
      )}
    </SpotlightCard>
  );
}
