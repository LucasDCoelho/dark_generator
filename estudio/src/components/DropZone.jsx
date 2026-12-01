import { useRef, useState } from 'react';
import { HugeiconsIcon } from '@hugeicons/react';

export default function DropZone({ accept, icon, title, hint, preview, done, onFile }) {
  const input = useRef(null);
  const [over, setOver] = useState(false);
  const take = (f) => f && onFile(f);
  return (
    <button type="button" className={`drop${over ? ' over' : ''}${done ? ' done' : ''}`}
      onClick={() => input.current?.click()}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files[0]); }}>
      <input ref={input} type="file" accept={accept} hidden onChange={(e) => { take(e.target.files[0]); e.target.value = ''; }} />
      {preview ? <img src={preview} alt="" className="drop-preview" /> : <span className="drop-ico"><HugeiconsIcon icon={icon} size={26} /></span>}
      <span className="drop-title">{title}</span>
      <span className="drop-hint">{hint}</span>
    </button>
  );
}
