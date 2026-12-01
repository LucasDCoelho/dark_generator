// Sessão por música (nome + tamanho do arquivo) no localStorage do navegador.
const PREFIX = 'estudio:v2:';

export const sessionKey = (file) => (file ? `${PREFIX}${file.name}:${file.size}` : null);

export function loadSession(key) {
  if (!key) return null;
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}

export function saveSession(key, rec) {
  if (!key) return;
  try { localStorage.setItem(key, JSON.stringify(rec)); } catch { /* sem espaço ou bloqueado: segue sem salvar */ }
}
