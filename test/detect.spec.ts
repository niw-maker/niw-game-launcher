import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { detectarSave } from '../src/main/saves/detect';

// perfil falso: arquivos alterados durante a "sessão" e fora dela
const R = mkdtempSync(join(tmpdir(), 'niwdet-'));
const sessao = { desde: Date.UTC(2026, 11, 14, 12, 0), ate: Date.UTC(2026, 11, 14, 12, 40) };
const arq = (p: string, quando: number) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, 'x'); utimesSync(p, quando / 1000, quando / 1000); };
const durante = sessao.desde + 20 * 60_000;
const antes = sessao.desde - 3 * 3600_000;
const appData = join(R, 'Roaming'), local = join(R, 'Local'), docs = join(R, 'Documents');
const jogo = join(R, 'jogos', 'Reanimal');

arq(join(appData, 'GSE Saves', '3015370', 'remote', 'slot1.sav'), durante); // emulador de Steam: o save do repack
arq(join(local, 'Everholm', 'Saved', 'SaveGames', 'Profile.sav'), antes); // caminho oficial, parado
arq(join(local, 'Everholm', 'Saved', 'Logs', 'Everholm.log'), durante); // log: ignora
arq(join(local, 'NVIDIA', 'DXCache', 'abc.bin'), durante); // cache de shader: ignora
arq(join(local, 'Temp', 'x.tmp'), durante);
arq(join(local, 'Google', 'Chrome', 'User Data', 'Default', 'History'), durante); // navegador: ignora
arq(join(docs, 'Outro App', 'config.ini'), durante); // só configuração: nota baixa
arq(join(jogo, 'Everholm', 'Saved', 'Config', 'GameUserSettings.ini'), durante);
arq(join(appData, 'Velho', 'save.sav'), antes); // fora da sessão

afterAll(() => rmSync(R, { recursive: true, force: true }));

describe('detector de save', () => {
  it('acha a pasta que o jogo alterou e ignora logs, caches, navegador e o que não mudou', async () => {
    const s = await detectarSave({ raizes: [appData, local, docs], pastaJogo: jogo, nomes: new Set(['reanimal', 'everholm']), ...sessao });
    expect(s[0].pasta).toBe(join(appData, 'GSE Saves', '3015370', 'remote'));
    expect(s[0].arquivos).toEqual(['slot1.sav']);
    const pastas = s.map((x) => x.pasta);
    expect(pastas.some((p) => /NVIDIA|Temp|Google|Velho|Logs/.test(p.slice(R.length)))).toBe(false);
    expect(pastas).not.toContain(join(local, 'Everholm', 'Saved', 'SaveGames'));
    expect(pastas).not.toContain(join(docs, 'Outro App'));
  });

  it('sem nada alterado na sessão, não sugere nada', async () => {
    const s = await detectarSave({ raizes: [appData, local, docs], pastaJogo: null, nomes: new Set(['x']), desde: Date.UTC(2020, 0, 1), ate: Date.UTC(2020, 0, 1, 1) });
    expect(s).toEqual([]);
  });
});
