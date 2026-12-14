// Jogos que o usuário mandou abrir e que ainda não apareceram rodando: mostra "Abrindo…" em vez de parecer que nada aconteceu.
import { useEffect, useState } from 'react';
import type { Game } from '@shared/types';
import { api } from './format';

const LIMITE = 3 * 60_000; // jogo que não apareceu em 3 min: para de mostrar
const abrindo = new Map<number, { nome: string; desde: number }>();
const ouvintes = new Set<() => void>();
const avisa = () => ouvintes.forEach((f) => f());
let ligado = false;

function liga() {
  if (ligado) return;
  ligado = true;
  api().onEvent((e) => { if (e.type === 'game-started' && e.gameId != null && abrindo.delete(e.gameId)) avisa(); });
  window.setInterval(() => {
    let mudou = false;
    for (const [id, x] of abrindo) if (Date.now() - x.desde > LIMITE) { abrindo.delete(id); mudou = true; }
    if (mudou) avisa();
  }, 5000);
}

/** Abre o jogo pelo launcher, marcando "Abrindo…" até ele aparecer rodando. */
export async function abrirJogo(g: Pick<Game, 'id' | 'name'>, onToast: (t: string) => void, opts: { online?: boolean } = {}) {
  liga();
  abrindo.set(g.id, { nome: g.name, desde: Date.now() });
  avisa();
  const r = await api().launchGame(g.id, opts);
  if (!r.ok) { abrindo.delete(g.id); avisa(); }
  if (!r.ok || r.message) onToast(r.message ?? 'Não consegui abrir');
}

/** Lista dos jogos abrindo agora (some quando o jogo aparece rodando). */
export function useAbrindo(): Map<number, string> {
  const [, setN] = useState(0);
  useEffect(() => { liga(); const f = () => setN((n) => n + 1); ouvintes.add(f); return () => { ouvintes.delete(f); }; }, []);
  return new Map([...abrindo].map(([id, x]) => [id, x.nome]));
}
