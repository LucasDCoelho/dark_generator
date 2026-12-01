import { HugeiconsIcon } from '@hugeicons/react';
import { YoutubeIcon, SmartPhone01Icon, Scissor01Icon, Album01Icon, FileMusicIcon, SubtitleIcon, Cancel01Icon, Download04Icon } from '@hugeicons/core-free-icons';
import SpotlightCard from '../bits/SpotlightCard/SpotlightCard.jsx';
import GlareHover from '../bits/GlareHover/GlareHover.jsx';
import StatusMark from '../bits/StatusMark/StatusMark.jsx';
import * as C from '../lib/core.js';

export const EXPORTS = [
  { kind: 'youtube', icon: YoutubeIcon, title: 'Vídeo YouTube', sub: '1920×1080 · música inteira', video: true },
  { kind: 'vertical', icon: SmartPhone01Icon, title: 'Vídeo vertical', sub: '1080×1920 · TikTok/Kwai', video: true },
  { kind: 'shorts', icon: Scissor01Icon, title: 'Shorts', sub: '1080×1920 · trecho', video: true },
  { kind: 'mp3', icon: Album01Icon, title: 'MP3 com capa', sub: 'capa + letra embutidas' },
  { kind: 'lrc', icon: FileMusicIcon, title: 'Letra .lrc', sub: 'players de música' },
  { kind: 'srt', icon: SubtitleIcon, title: 'Legenda .srt', sub: 'legenda (CC) do YouTube' },
];

const mb = (n) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(n > 10485760 ? 0 : 1)} MB`);

function Detail({ st }) {
  if (!st) return null;
  if (st.status === 'running') {
    const left = st.fps > 0 ? ((1 - st.frac) * st.frames) / st.fps : 0;
    return <span className="exp-detail">{Math.round(st.frac * 100)}%{left > 2 ? ` · falta ~${C.fmtClock(left)}` : ''}</span>;
  }
  if (st.status === 'done') return <a className="exp-detail" href={st.url} download={st.name} onClick={(e) => e.stopPropagation()}>Baixar de novo · {mb(st.size)}</a>;
  if (st.status === 'failed') return <span className="exp-detail bad-text" title={st.message}>Falhou: {st.message}</span>;
  return null;
}

export default function ExportPanel({ state, busy, canExport, onExport, onCancel, videoSupported }) {
  return (
    <SpotlightCard className="panel" spotlightColor="rgba(255, 77, 94, 0.22)" intensity={0.18} spotlightSize={420}>
      <h2 className="panel-title"><span className="n"><HugeiconsIcon icon={Download04Icon} size={13} /></span>Exportar</h2>
      {!videoSupported && <p className="warn small">Este navegador não gera vídeo (falta WebCodecs). Use Chrome ou Edge no computador. MP3, letra e legenda funcionam.</p>}
      <div className="exports">
        {EXPORTS.map((x) => {
          const st = state[x.kind];
          const running = st?.status === 'running';
          const disabled = !canExport(x) || (busy && !running);
          return (
            <GlareHover key={x.kind} background="transparent" borderRadius="12px" glareColor="#ff8a96" glareOpacity={0.22} className={`exp-wrap${disabled ? ' off' : ''}`}>
              <button type="button" className={`exp${running ? ' busy' : ''}`} disabled={disabled} onClick={() => (running ? onCancel() : onExport(x.kind))}>
                <span className="exp-head">
                  <HugeiconsIcon icon={x.icon} size={18} />
                  <b>{x.title}</b>
                  {st && st.status !== 'idle' && (
                    <StatusMark status={st.status} progress={running ? st.frac : undefined} size={18} color="#ff4d5e" doneColor="#3fbf5a" />
                  )}
                </span>
                <span className="exp-sub">{x.sub}</span>
                <Detail st={st} />
                {running && <span className="exp-cancel"><HugeiconsIcon icon={Cancel01Icon} size={12} />clique para cancelar</span>}
                {running && <span className="exp-bar"><i style={{ width: `${(st.frac * 100).toFixed(1)}%` }} /></span>}
              </button>
            </GlareHover>
          );
        })}
      </div>
      <p className="muted small">Os vídeos são gerados aqui mesmo, mais rápido que o tempo real em computadores comuns. Mantenha a aba aberta até terminar.</p>
    </SpotlightCard>
  );
}
