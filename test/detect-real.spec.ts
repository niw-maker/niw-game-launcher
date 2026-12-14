// Detector de save no perfil real deste PC, só lendo (NIWGL_DETECTAR="desde,ate[,pasta do jogo]"; nomes em NIWGL_DETECTAR_NOMES).
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectarSave } from '../src/main/saves/detect';
import { ambientePadrao } from '../src/main/uninstall';

const arg = process.env.NIWGL_DETECTAR;

describe.skipIf(!arg)('detector de save: perfil real (só leitura)', () => {
  it('sugere pastas', async () => {
    const [desde, ate, pasta] = arg!.split(',');
    const a = ambientePadrao();
    const t = Date.now();
    const s = await detectarSave({
      raizes: [a.appData, a.localAppData, a.localLow, a.documents, a.savedGames, join(a.publicDir, 'Documents'), join(a.programData, 'Steam')],
      pastaJogo: pasta || null, desde: Number(desde), ate: Number(ate), nomes: new Set((process.env.NIWGL_DETECTAR_NOMES ?? '').split(',')),
    });
    console.log(`levou ${Date.now() - t} ms`);
    for (const x of s) console.log(`nota ${x.nota} | ${x.pasta} | ${x.total} arq: ${x.arquivos.join(', ')}`);
    expect(Array.isArray(s)).toBe(true);
  }, 180_000);
});
