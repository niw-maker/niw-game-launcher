import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { achaSaves, apagarRestos, nomesDoJogo, podeApagar, procurarRestos, type Ambiente, type Contexto, type JogoParaDesinstalar } from '../src/main/uninstall';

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
const guardados = join(H, 'Documents', 'NiwGameLauncher', 'Saves guardados');
const jogo = join(repacks, 'Bopl Battle [OFME]');
const outro = join(repacks, 'Outro Jogo');
const arq = (p: string, txt = 'x'.repeat(100)) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, txt); };

arq(join(jogo, 'BoplBattle.exe'));
arq(join(jogo, 'BoplBattle_Data', 'app.info'), 'Johan Gronvall\nBopl Battle\n');
arq(join(jogo, 'SaveData', 'slot1.dat'), 'progresso do jogador'); // save dentro da pasta do jogo (alguns repacks fazem isso)
arq(join(outro, 'Outro.exe'));
arq(join(amb.localLow, 'Johan Gronvall', 'Bopl Battle', 'Player.log')); // só log: pode apagar
arq(join(amb.localLow, 'Johan Gronvall', 'Outro Produto', 'x.txt')); // mesma empresa, outro jogo: fica
arq(join(amb.appData, 'BoplBattle', 'config.ini')); // configuração: pode apagar
arq(join(amb.localAppData, 'BoplBattle', 'Saves', 'mundo1.bin')); // pasta de dados com save dentro: fica
arq(join(amb.documents, 'My Games', 'Bopl Battle', 'qualquer.dat')); // My Games: sempre fica
arq(join(amb.appData, 'Goldberg SteamEmu Saves', '1686940', 'achievements.json')); // save conhecido: fica
arq(join(amb.appData, 'Discord', 'settings.json')); // nada a ver: fica
arq(join(amb.desktop, 'Bopl Battle.lnk'));
arq(join(amb.desktop, 'Outro.lnk'));
const atalhos: Record<string, string> = { [join(amb.desktop, 'Bopl Battle.lnk')]: join(jogo, 'BoplBattle.exe'), [join(amb.desktop, 'Outro.lnk')]: join(outro, 'Outro.exe') };

const ctx: Contexto = {
  amb, protegidas: [repacks, guardados], outrosJogos: [outro], pastaSavesGuardados: guardados,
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

  it('reconhece pastas e arquivos com cara de save', () => {
    expect(achaSaves(jogo)).toEqual([join(jogo, 'SaveData')]);
    expect(achaSaves(join(amb.localAppData, 'BoplBattle'))).toEqual([join(amb.localAppData, 'BoplBattle', 'Saves')]);
    expect(achaSaves(join(amb.appData, 'BoplBattle'))).toEqual([]);
  });

  it('acha os restos deste jogo e marca os saves como mantidos (nunca apagados)', async () => {
    const itens = await procurarRestos(j, ctx);
    const apagaveis = (t: string) => itens.filter((x) => x.tipo === t && !x.mantido).map((x) => x.caminho).sort();
    const mantidos = itens.filter((x) => x.mantido).map((x) => x.caminho).sort();
    expect(apagaveis('pasta-jogo')).toEqual([jogo]);
    expect(itens.find((x) => x.tipo === 'pasta-jogo')!.rotulo).toMatch(/save achado dentro dela é copiado/);
    expect(apagaveis('dados')).toEqual([join(amb.appData, 'BoplBattle'), join(amb.localLow, 'Johan Gronvall', 'Bopl Battle')].sort());
    expect(mantidos).toEqual([
      join(amb.appData, 'Goldberg SteamEmu Saves', '1686940'),
      join(amb.documents, 'My Games', 'Bopl Battle'),
      join(amb.localAppData, 'BoplBattle'),
      'HKCU\\Software\\Johan Gronvall\\Bopl Battle',
    ].sort());
    expect(itens.filter((x) => x.mantido).every((x) => !x.marcado)).toBe(true);
    expect(apagaveis('registro')).toEqual(['HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Bopl_is1']);
    expect(itens.find((x) => x.caminho.endsWith('Bopl_is1'))!.admin).toBe(true);
    expect(apagaveis('atalho')).toEqual([join(amb.desktop, 'Bopl Battle.lnk')]);
    expect(itens.every((x) => !/discord|outro/i.test(x.caminho))).toBe(true);
  });

  it('nunca apaga pastas largas, a pasta de repacks nem o que contém outro jogo', () => {
    for (const p of [amb.appData, amb.localLow, amb.documents, join(amb.documents, 'My Games'), repacks, join(H, 'Documents'), 'C:\\', 'C:\\Windows\\System32\\x', 'C:\\Program Files'])
      expect(podeApagar(p, ctx), p).toBe(false);
    expect(podeApagar(jogo, ctx)).toBe(true);
    expect(podeApagar(outro, { ...ctx, outrosJogos: [join(outro, 'sub')] })).toBe(false);
  });

  it('apaga o resto, guarda o save de dentro da pasta do jogo e nunca toca nos saves', async () => {
    const todos = await procurarRestos(j, ctx);
    // mesmo que um item mantido chegue marcado (ex.: erro na tela), ele não é apagado
    const itens = [...todos.filter((x) => x.tipo !== 'registro'), ...todos.filter((x) => x.mantido)];
    const r = await apagarRestos(itens, ctx, () => undefined, j);
    expect(r.falhas).toEqual([]);
    expect(existsSync(jogo)).toBe(false);
    // o save de dentro da pasta do jogo foi copiado antes
    expect(r.savesGuardados).toBeTruthy();
    expect(readFileSync(join(r.savesGuardados!, 'SaveData', 'slot1.dat'), 'utf8')).toBe('progresso do jogador');
    expect(readdirSync(guardados).length).toBe(1);
    // saves continuam
    expect(existsSync(join(amb.appData, 'Goldberg SteamEmu Saves', '1686940', 'achievements.json'))).toBe(true);
    expect(existsSync(join(amb.documents, 'My Games', 'Bopl Battle', 'qualquer.dat'))).toBe(true);
    expect(existsSync(join(amb.localAppData, 'BoplBattle', 'Saves', 'mundo1.bin'))).toBe(true);
    // o resto saiu
    expect(existsSync(join(amb.localLow, 'Johan Gronvall', 'Bopl Battle'))).toBe(false);
    expect(existsSync(join(amb.appData, 'BoplBattle'))).toBe(false);
    expect(existsSync(join(amb.desktop, 'Bopl Battle.lnk'))).toBe(false);
    // e o que não é dele ficou
    expect(existsSync(join(amb.localLow, 'Johan Gronvall', 'Outro Produto'))).toBe(true);
    expect(existsSync(join(amb.desktop, 'Outro.lnk'))).toBe(true);
    expect(existsSync(outro)).toBe(true);
    expect(existsSync(repacks)).toBe(true);
    expect(existsSync(join(amb.appData, 'Discord'))).toBe(true);
  });

  it('pasta de dados que ganhou save depois da busca não é apagada', async () => {
    const p = join(amb.appData, 'JogoX');
    arq(join(p, 'config.ini'));
    const it = { id: 'dados:x', tipo: 'dados' as const, caminho: p, rotulo: 'Dados', bytes: 1, admin: false, marcado: true };
    arq(join(p, 'Saves', 'novo.bin'));
    const r = await apagarRestos([it], ctx, () => undefined, j);
    expect(existsSync(join(p, 'Saves', 'novo.bin'))).toBe(true);
    expect(r.falhas[0]).toMatch(/tem save/);
  });

  it('jogo da Steam é desinstalado pela Steam', async () => {
    const itens = await procurarRestos({ ...j, fonte: 'steam', pasta: null, exe: null, saves: [] }, ctx);
    expect(itens[0]).toMatchObject({ tipo: 'steam', caminho: 'steam://uninstall/1686940' });
    const abertos: string[] = [];
    await apagarRestos([itens[0]], ctx, (u) => abertos.push(u), j);
    expect(abertos).toEqual(['steam://uninstall/1686940']);
  });
});

describe('restos de jogo já apagado (a pasta não existe mais)', () => {
  it('acha configurações, entrada em Programas instalados e atalho; saves continuam mantidos', async () => {
    const apagado = join(repacks, 'Jogo Apagado');
    arq(join(amb.appData, 'JogoApagado', 'settings.ini'));
    arq(join(amb.localAppData, 'JogoApagado', 'Saves', 'slot.sav'));
    arq(join(amb.desktop, 'Jogo Apagado.lnk'));
    const c: Contexto = {
      ...ctx,
      alvoAtalho: (l) => (l === join(amb.desktop, 'Jogo Apagado.lnk') ? join(apagado, 'JogoApagado.exe') : null),
      entradasDesinstalacao: async () => [{ chave: 'HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\JogoApagado', nome: 'Jogo Apagado', local: apagado, desinstalador: '', icone: '' }],
      chaveExiste: async () => false,
    };
    const itens = await procurarRestos({ nome: 'Jogo Apagado', fonte: 'pasta', pasta: apagado, exe: join(apagado, 'JogoApagado.exe'), steamAppId: null, saves: [], savesRegistro: [] }, c);
    const por = (t: string) => itens.filter((x) => x.tipo === t);
    expect(existsSync(apagado)).toBe(false);
    expect(por('pasta-jogo')).toEqual([]);
    expect(por('dados').map((x) => x.caminho)).toEqual([join(amb.appData, 'JogoApagado')]);
    expect(por('save').map((x) => [x.caminho, !!x.mantido])).toEqual([[join(amb.localAppData, 'JogoApagado'), true]]);
    expect(por('registro')).toHaveLength(1);
    expect(por('atalho').map((x) => x.caminho)).toEqual([join(amb.desktop, 'Jogo Apagado.lnk')]);
  });
});
