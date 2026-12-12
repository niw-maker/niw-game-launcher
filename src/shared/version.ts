// Comparação de versões "1.2.3" (sufixos de pré-lançamento são ignorados).
export function isNewer(remote: string, local: string): boolean {
  const p = (v: string) => v.replace(/^v/, '').split(/[.-]/).slice(0, 3).map((x) => parseInt(x, 10) || 0);
  const a = p(remote);
  const b = p(local);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}
