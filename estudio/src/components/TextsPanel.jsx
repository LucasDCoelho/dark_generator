import { useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';
import { Copy01Icon, Tick02Icon } from '@hugeicons/core-free-icons';

function CopyField({ label, value, big, limit, onCopied }) {
  const [ok, setOk] = useState(false);
  const copy = async () => {
    try { await navigator.clipboard.writeText(value); setOk(true); onCopied?.(label); setTimeout(() => setOk(false), 1400); }
    catch { /* sem permissão de área de transferência: o texto continua selecionável */ }
  };
  const n = [...value].length;
  return (
    <div className={`out${big ? ' big' : ''}`}>
      <div className="out-head">
        <span>{label}</span>
        {limit && <span className={n > limit ? 'bad-text' : 'muted'}>{n}/{limit}</span>}
        <button type="button" className="ghost mini" onClick={copy}>
          <HugeiconsIcon icon={ok ? Tick02Icon : Copy01Icon} size={13} />{ok ? 'Copiado' : 'Copiar'}
        </button>
      </div>
      <div className="out-body">{value}</div>
    </div>
  );
}

const FIELD_DEFS = [
  ['theme', 'Tema / subtítulo', 'Ex.: Música da Asuka | Evangelion'],
  ['ai', 'Feita com', 'Ex.: Suno AI'],
  ['tags', 'Hashtags', 'Evangelion, Asuka, MúsicaAnime'],
  ['art', 'Crédito da arte', 'Ex.: mangá X, de Fulano (versão colorizada)'],
  ['rights', 'Direitos', 'Ex.: Personagem © Estúdio. Vídeo de fã.'],
];

export default function TextsPanel({ fields, setFields, texts, onCopied }) {
  const set = (k) => (e) => setFields((f) => ({ ...f, [k]: e.target.value }));
  return (
    <div className="texts">
      <div className="grid-fields">
        {FIELD_DEFS.map(([k, label, ph]) => (
          <label key={k} className="field">{label}<input value={fields[k]} placeholder={ph} onChange={set(k)} /></label>
        ))}
        <label className="field wide">Sobre a música<textarea rows={3} value={fields.about} placeholder="Uma ou duas frases que abrem a descrição" onChange={set('about')} /></label>
      </div>
      <h3>YouTube · vídeo completo</h3>
      <CopyField label="Título" value={texts.ytTitle} limit={100} onCopied={onCopied} />
      <CopyField label="Título alternativo" value={texts.ytTitleAlt} limit={100} onCopied={onCopied} />
      <CopyField label="Descrição" value={texts.ytDesc} big onCopied={onCopied} />
      <CopyField label="Tags" value={texts.ytTags} limit={500} onCopied={onCopied} />
      <h3>Shorts</h3>
      <CopyField label="Título" value={texts.shortsTitle} limit={100} onCopied={onCopied} />
      <CopyField label="Descrição" value={texts.shortsDesc} big onCopied={onCopied} />
      <CopyField label="Comentário fixado" value={texts.pinned} onCopied={onCopied} />
      <h3>TikTok · Kwai · Reels</h3>
      <CopyField label="Legenda" value={texts.social} onCopied={onCopied} />
      <details className="checklist">
        <summary>Checklist dos campos do YouTube</summary>
        <ul>
          <li><b>Público:</b> "Não é conteúdo para crianças".</li>
          <li><b>Conteúdo alterado ou sintético:</b> "Sim" se a voz ou a música foram geradas por IA.</li>
          <li><b>Categoria:</b> Música · <b>Idioma:</b> o da letra.</li>
          <li><b>Legendas:</b> envie o <code>.srt</code> em Legendas → Enviar arquivo → Com sincronização.</li>
          <li><b>Shorts → Vídeo relacionado:</b> publique o vídeo completo antes e vincule. Se o campo ainda não liberar, publique o Shorts e adicione depois em Studio → Conteúdo → Shorts → Detalhes.</li>
          <li><b>Links:</b> links em descrições e comentários de Shorts não são clicáveis; o "Vídeo relacionado" é o único link de verdade.</li>
          <li><b>Duração:</b> Shorts e Reels aceitam até 3 min; a música inteira vai no TikTok e no YouTube normal.</li>
        </ul>
      </details>
    </div>
  );
}
