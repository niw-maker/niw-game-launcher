// Espaço em disco antes de baixar: o download não começa se não couber, e avisa quando a instalação
// (repacks são comprimidos: instalados ocupam 2 a 3 vezes o download) pode não caber.
import { mkdirSync, statfsSync } from 'node:fs';

/** Bytes livres no disco da pasta (null = não deu para saber). */
export function espacoLivre(pasta: string): number | null {
  try {
    mkdirSync(pasta, { recursive: true });
    const s = statfsSync(pasta);
    return Number(s.bavail) * Number(s.bsize);
  } catch { return null; }
}

const gb = (b: number) => `${(b / 1024 ** 3).toFixed(1).replace('.', ',')} GB`;

export function confereEspaco(tamanho: number | null | undefined, livre: number | null): { ok: boolean; aviso?: string } {
  if (!tamanho || tamanho <= 0 || livre == null) return { ok: true };
  if (livre < tamanho + 1024 ** 3) return { ok: false, aviso: `Falta espaço: o download tem ${gb(tamanho)} e só há ${gb(livre)} livres no disco da pasta de downloads.` };
  if (livre < tamanho * 3) return { ok: true, aviso: `Atenção: há ${gb(livre)} livres. Repacks instalados costumam ocupar 2 a 3 vezes o download (${gb(tamanho)}); pode faltar espaço na instalação.` };
  return { ok: true };
}
