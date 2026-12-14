import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { apagarRestos, nomesDoJogo, podeApagar, procurarRestos, type Ambiente, type Contexto, type JogoParaDesinstalar } from '../src/main/uninstall';

// um "PC falso": perfil, pasta de repacks e os restos que um jogo Unity deixa
const R = mkdtempSync(join(tmpdir(), 'niwdes-'));
const H = join(R, 'Users', 'Lucas');
const amb: Ambiente = {
  home: H, appData: join(H, 'AppData', 'Roaming'), localAppData: join(H, 'AppData', 'Local'), localLow: join(H, 'AppData', 'LocalLow'),
  documents: join(H, 'Documents'), savedGames: join(H, 'Saved Games'), publicDir: join(R, 'Users', 'Public'), programData: join(R, 'ProgramData'),
  desktop: join(H, 'Desktop'), desktopComum: join(R, 'Users', 'Public', 'Desktop'),
  startMenu: join(H, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  startMenuComum: join(R, 'ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
};
const repacks = join(H, 'Documents', 'jogoshydra');
const jogo = join(repacks, 'Bopl Battle [OFME]');
const outro = join(repacks, 'Outro Jogo');
const arq = (p: string, txt = 'x'.repeat(100)) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, txt); };

arq(join(jogo, 'BoplBattle.exe'));
arq(join(jogo, 'BoplBattle_Data', 'app.info'), 'Johan Gronvall\nBopl Battle\n');
arq(join(outro, 'Outro.exe'));
arq(join(amb.localLow, 'Johan Gronvall', 'Bopl Battle', 'Player.log'));
arq(join(amb.localLow, 'Johan Gronvall', 'Outro Produto', 'x.txt')); // mesma empresa, outro jogo: fica
arq(join(amb.appData, 'BoplBattle', 'config.ini'));
arq(join(amb.documents, 'My Games', 'Bopl Battle', 'save.dat'));
arq(join(amb.appData, 'Goldberg SteamEmu Saves', '1686940', 'achievements.json'));
arq(join(amb.appData, 'Discord', 'settings.json')); // nada a ver: fica
arq(join(amb.desktop, 'Bopl Battle.lnk'));
arq(join(amb.desktop, 'Outro.lnk'));
const atalhos: Record<string, string> = { [join(amb.desktop, 'Bopl Battle.lnk')]: join(jogo, 'BoplBattle.exe'), [join(amb.desktop, 'Outro.lnk')]: join(outro, 'Outro.exe') };

const ctx: Contexto = {
  amb, protegidas: [repacks], outrosJogos: [outro],
  alvoAtalho: (l) => atalhos[l] ?? null,
  entradasDesinstalacao: async () => [
    { chave: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Bopl_is1', nome: 'Bopl Battle', local: jogo + '\\', desinstalador: `"${jogo}\\unins000.exe"`, icone: '' },
    { chave: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Outro', nome: 'Outro', local: outro, desinstalador: '', icone: '' },
  ],
  chaveExiste: async (k) => k === 'HKCU\\Software\\Johan Gronvall\\Bopl Battle',
};
const j: JogoParaDesinstalar = {
  nome: 'Bopl Battle', fonte: 'pasta', pasta: jogo, exe: join(jogo, 'BoplBattle.exe'), steamAppId: 1686940,
  saves: [join(amb.appData, 'Goldberg SteamEmu Saves', '1686940')], savesRegistro: [],
};

afterAll(() => rmSync(R, { recursive: true, force: true }));

describe('desinstalação sem restos', () => {
  it('tira o nome do jogo do exe e do app.info do Unity', () => {
    const n = nomesDoJogo(j);
    expect(n.unity).toEqual({ empresa: 'Johan Gronvall', produto: 'Bopl Battle' });
    expect([...n.nomes]).toContain('boplbattle');
  });

  it('acha a pasta, saves, dados, registro e atalhos só deste jogo', async () => {
    const itens = await procurarRestos(j, ctx);
    const por = (t: string) => itens.filter((x) => x.tipo === t).map((x) => x.caminho);
    expect(por('pasta-jogo')).toEqual([jogo]);
    expect(por('save')).toEqual([join(amb.appData, 'Goldberg SteamEmu Saves', '1686940')]);
    expect(por('dados').sort()).toEqual([join(amb.appData, 'BoplBattle'), join(amb.documents, 'My Games', 'Bopl Battle'), join(amb.localLow, 'Johan Gronvall', 'Bopl Battle')].sort());
    expect(por('registro').sort()).toEqual(['HKCU\\Software\\Johan Gronvall\\Bopl Battle', 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Bopl_is1'].sort());
    expect(itens.find((x) => x.caminho.endsWith('Bopl_is1'))!.admin).toBe(true);
    expect(por('atalho')).toEqual([join(amb.desktop, 'Bopl Battle.lnk')]);
    expect(itens.every((x) => !/discord|outro/i.test(x.caminho))).toBe(true);
    expect(itens.find((x) => x.tipo === 'pasta-jogo')!.bytes).toBeGreaterThan(0);
  });

  it('nunca apaga pastas largas, a pasta de repacks nem o que contém outro jogo', () => {
    for (const p of [amb.appData, amb.localLow, amb.documents, join(amb.documents, 'My Games'), repacks, join(H, 'Documents'), 'C:\\', 'C:\\Windows\\System32\\x', 'C:\\Program Files'])
      expect(podeApagar(p, ctx), p).toBe(false);
    expect(podeApagar(jogo, ctx)).toBe(true);
    expect(podeApagar(outro, { ...ctx, outrosJogos: [join(outro, 'sub')] })).toBe(false);
  });

  it('apaga o que foi escolhido, limpa pastas vazias e não toca no resto', async () => {
    const itens = (await procurarRestos(j, ctx)).filter((x) => x.tipo !== 'registro');
    const r = await apagarRestos(itens, ctx, () => undefined);
    expect(r.falhas).toEqual([]);
    expect(existsSync(jogo)).toBe(false);
    expect(existsSync(join(amb.localLow, 'Johan Gronvall', 'Bopl Battle'))).toBe(false);
    expect(existsSync(join(amb.localLow, 'Johan Gronvall', 'Outro Produto'))).toBe(true); // a empresa tem outro jogo: fica
    expect(existsSync(join(amb.appData, 'Goldberg SteamEmu Saves', '1686940'))).toBe(false);
    expect(existsSync(join(amb.desktop, 'Bopl Battle.lnk'))).toBe(false);
    expect(existsSync(join(amb.desktop, 'Outro.lnk'))).toBe(true);
    expect(existsSync(outro)).toBe(true);
    expect(existsSync(repacks)).toBe(true);
    expect(existsSync(join(amb.appData, 'Discord'))).toBe(true);
    expect(r.liberados).toBeGreaterThan(0);
  });

  it('jogo da Steam é desinstalado pela Steam', async () => {
    const itens = await procurarRestos({ ...j, fonte: 'steam', pasta: null, exe: null, saves: [] }, ctx);
    expect(itens[0]).toMatchObject({ tipo: 'steam', caminho: 'steam://uninstall/1686940' });
    const abertos: string[] = [];
    await apagarRestos([itens[0]], ctx, (u) => abertos.push(u));
    expect(abertos).toEqual(['steam://uninstall/1686940']);
  });
});
