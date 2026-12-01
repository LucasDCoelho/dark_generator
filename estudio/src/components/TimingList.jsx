import { useEffect, useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { PlayIcon, MinusSignIcon, PlusSignIcon } from '@hugeicons/core-free-icons';
import * as C from '../lib/core.js';

function parseClock(str) {
  const parts = String(str).trim().replace(',', '.').split(':').map(Number);
  if (!str || parts.some(isNaN)) return NaN;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

function TimeInput({ value, onCommit }) {
  const [text, setText] = useState(C.fmtClock(value, true));
  useEffect(() => setText(C.fmtClock(value, true)), [value]);
  const commit = () => {
    const t = parseClock(text);
    if (isNaN(t)) setText(C.fmtClock(value, true)); else if (Math.abs(t - value) > 0.004) onCommit(t);
  };
  return <input className="mono t-input" value={text} aria-label="Início do verso" onChange={(e) => setText(e.target.value)}
    onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />;
}

export default function TimingList({ lines, sections, weakCheck, player, onSeek, onShift, onSet }) {
  const [now, setNow] = useState(-1);
  const box = useRef(null);
  useEffect(() => {
    const el = player.current;
    if (!el) return undefined;
    const upd = () => {
      const t = el.currentTime;
      let i = -1;
      for (let k = 0; k < lines.length; k++) { if (lines[k].s - 0.3 <= t) i = k; else break; }
      setNow(i);
    };
    el.addEventListener('timeupdate', upd); el.addEventListener('seeked', upd);
    return () => { el.removeEventListener('timeupdate', upd); el.removeEventListener('seeked', upd); };
  }, [lines, player]);
  useEffect(() => {
    const list = box.current, row = list?.querySelector(`[data-i="${now}"]`);
    if (!row || player.current?.paused) return;
    const top = row.offsetTop - list.offsetTop;
    if (top < list.scrollTop + 24 || top > list.scrollTop + list.clientHeight - 48) list.scrollTo({ top: top - list.clientHeight / 3, behavior: 'smooth' });
  }, [now, player]);

  let lastSec = -1;
  return (
    <div className="timing-list" ref={box}>
      {lines.map((l, i) => {
        const head = l.section !== lastSec && sections[l.section]?.name;
        lastSec = l.section;
        const weak = weakCheck && l.words.filter((w) => w.ok).length < l.words.length / 2;
        return (
          <div key={i}>
            {head && <div className="tsec">{sections[l.section].name}</div>}
            <div className={`trow${i === now ? ' now' : ''}`} data-i={i}>
              <button type="button" className="icon-btn" title="Ouvir a partir daqui" onClick={() => onSeek(Math.max(0, l.s - 1.5))}>
                <HugeiconsIcon icon={PlayIcon} size={14} />
              </button>
              <TimeInput value={l.s} onCommit={(t) => onSet(i, t)} />
              <span className="nudge">
                <button type="button" className="icon-btn" title="Adiantar 0,1s" onClick={() => onShift(i, -0.1)}><HugeiconsIcon icon={MinusSignIcon} size={12} /></button>
                <button type="button" className="icon-btn" title="Atrasar 0,1s" onClick={() => onShift(i, 0.1)}><HugeiconsIcon icon={PlusSignIcon} size={12} /></button>
              </span>
              <span className={`txt${weak ? ' weak' : ''}`} title={weak ? 'Poucas palavras reconhecidas: confira este tempo' : l.text}>{l.text}</span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
