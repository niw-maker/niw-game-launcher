import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { regDeleteKey, regGet, regSet, restoreSnapshot, takeSnapshot } from '../src/main/steam/registry';
import { OwnSteam, steamIdFromTcnoBat } from '../src/main/steam/ownSteam';
import { AccountLauncher } from '../src/main/steam/accountLauncher';
import { parseVdf, vobj, vstr } from '../src/main/steam/vdf';

// chave só de teste: nunca a da Valve
const KEY = 'HKCU\\Software\\NiwGameLauncherTest';
const TMP = join(__dirname, 'tmp', 'accounts');

afterAll(() => {
  regDeleteKey(KEY);
  rmSync(TMP, { recursive: true, force: true });
});

const LOGINUSERS = `"users"
{
	"76561198000000001"
	{
		"AccountName"		"conta_a"
		"PersonaName"		"Conta A"
		"RememberPassword"		"1"
		"WantsOfflineMode"		"0"
		"MostRecent"		"1"
	}
	"76561198000000002"
	{
		"AccountName"		"conta_b"
		"PersonaName"		"Conta B"
		"MostRecent"		"0"
	}
}
`;

function fakeOwnSteam(name: string) {
  const dir = join(TMP, name);
  mkdirSync(join(dir, 'config'), { recursive: true });
  writeFileSync(join(dir, 'steam.exe'), '');
  writeFileSync(join(dir, 'config', 'loginusers.vdf'), LOGINUSERS);
  return new OwnSteam(dir);
}

describe('registro (chave de teste)', () => {
  it('grava, lê e restaura texto, número e valor padrão', () => {
    regSet(KEY, 'AutoLoginUser', { type: 'REG_SZ', data: 'original' });
    regSet(KEY, 'RememberPassword', { type: 'REG_DWORD', data: '0' });
    const items = [
      { key: KEY, name: 'AutoLoginUser' },
      { key: KEY, name: 'RememberPassword' },
      { key: KEY, name: 'NaoExistia' },
      { key: KEY + '\\Shell\\Open\\Command', name: '' },
    ];
    const snap = takeSnapshot(items);
    expect(snap.map((s) => s.value?.data ?? null)).toEqual(['original', '0', null, null]);

    regSet(KEY, 'AutoLoginUser', { type: 'REG_SZ', data: 'outra_conta' });
    regSet(KEY, 'RememberPassword', { type: 'REG_DWORD', data: '1' });
    regSet(KEY, 'NaoExistia', { type: 'REG_SZ', data: 'x' });
    regSet(KEY + '\\Shell\\Open\\Command', '', { type: 'REG_SZ', data: '"C:\\Steam\\steam.exe" -- "%1"' });
    expect(regGet(KEY + '\\Shell\\Open\\Command', '')?.data).toBe('"C:\\Steam\\steam.exe" -- "%1"');
    expect(regGet(KEY, 'RememberPassword')).toEqual({ type: 'REG_DWORD', data: '1' });

    restoreSnapshot(snap);
    expect(regGet(KEY, 'AutoLoginUser')?.data).toBe('original');
    expect(regGet(KEY, 'RememberPassword')?.data).toBe('0');
    expect(regGet(KEY, 'NaoExistia')).toBeNull();
    expect(regGet(KEY + '\\Shell\\Open\\Command', '')).toBeNull();
  });
});

describe('Steam do launcher', () => {
  it('marca a conta certa para entrar sozinha, offline', () => {
    const own = fakeOwnSteam('login');
    own.setLoginFor('76561198000000002', true);
    const users = vobj(parseVdf(readFileSync(join(own.dir, 'config', 'loginusers.vdf'), 'utf8')), 'users')!;
    expect(vstr(users, '76561198000000002', 'MostRecent')).toBe('1');
    expect(vstr(users, '76561198000000002', 'WantsOfflineMode')).toBe('1');
    expect(vstr(users, '76561198000000002', 'SkipOfflineModeWarning')).toBe('1');
    expect(vstr(users, '76561198000000002', 'AllowAutoLogin')).toBe('1');
    expect(vstr(users, '76561198000000001', 'MostRecent')).toBe('0');
    expect(vstr(users, '76561198000000001', 'WantsOfflineMode')).toBe('0');
    own.setLoginFor('76561198000000002', false);
    expect(vstr(vobj(parseVdf(readFileSync(join(own.dir, 'config', 'loginusers.vdf'), 'utf8')), 'users'), '76561198000000002', 'WantsOfflineMode')).toBe('0');
    expect(own.accountName('76561198000000002')).toBe('conta_b');
    expect(() => own.setLoginFor('76561198999999999', true)).toThrow();
  });

  it('remove conta', () => {
    const own = fakeOwnSteam('remover');
    own.removeAccount('76561198000000001');
    expect(own.accounts().map((a) => a.accountName)).toEqual(['conta_b']);
  });

  it('copia as bibliotecas da Steam principal sem duplicar', () => {
    const main = join(TMP, 'principal');
    const lib2 = join(TMP, 'SteamLibrary');
    mkdirSync(join(main, 'steamapps'), { recursive: true });
    mkdirSync(join(lib2, 'steamapps'), { recursive: true });
    writeFileSync(join(main, 'steamapps', 'libraryfolders.vdf'), `"libraryfolders" { "0" { "path" "${main.replace(/\\/g, '\\\\')}" } "1" { "path" "${lib2.replace(/\\/g, '\\\\')}" } }`);
    const own = fakeOwnSteam('libs');
    own.syncLibraries(main);
    own.syncLibraries(main); // de novo: não pode duplicar
    for (const f of [join(own.dir, 'steamapps', 'libraryfolders.vdf'), join(own.dir, 'config', 'libraryfolders.vdf')]) {
      const lf = vobj(parseVdf(readFileSync(f, 'utf8')), 'libraryfolders')!;
      const paths = Object.values(lf).map((v) => (typeof v === 'object' ? vstr(v, 'path') : null));
      expect(paths).toEqual([own.dir, main, lib2]);
    }
  });

  it('lê o SteamID dos .bat do TcNo', () => {
    expect(steamIdFromTcnoBat('"...TcNo-Acc-Switcher.exe" +s:76561198722646538:0 -silent')).toBe('76561198722646538');
    expect(steamIdFromTcnoBat('start game.exe')).toBeNull();
  });
});

describe('fim da sessão de conta', () => {
  const ownProc = (own: OwnSteam) => ({ pid: 1, name: 'steam', path: join(own.dir, 'steam.exe') });

  function withState(name: string) {
    const own = fakeOwnSteam(name);
    const stateFile = join(TMP, `${name}.json`);
    regSet(KEY, 'AutoLoginUser', { type: 'REG_SZ', data: 'conta_b' }); // como se a troca tivesse acontecido
    writeFileSync(stateFile, JSON.stringify({
      kind: 'jogo', gameId: 5, appId: 10, steamId: '76561198000000002', offline: true,
      mainWasRunning: false, mainSteamPath: join(TMP, 'principal'),
      snapshot: [{ key: KEY, name: 'AutoLoginUser', value: { type: 'REG_SZ', data: 'principal' } }],
      startedAt: Date.now(),
    }));
    return { own, stateFile };
  }

  it('launcher reaberto depois de cair, com a Steam do launcher fechada: restaura na hora', async () => {
    const { own, stateFile } = withState('recupera');
    const al = new AccountLauncher(own, stateFile, () => false);
    expect(al.active()?.gameId).toBe(5);
    const done = new Promise((ok) => al.once('finished', ok));
    al.onSnapshot([]);
    await done;
    expect(regGet(KEY, 'AutoLoginUser')?.data).toBe('principal');
    expect(existsSync(stateFile)).toBe(false);
    expect(al.active()).toBeNull();
  });

  it('Steam do launcher fechada pelo usuário: só restaura depois de 3 fotos sem ela', async () => {
    const { own, stateFile } = withState('fechou');
    const al = new AccountLauncher(own, stateFile, () => false);
    al.onSnapshot([ownProc(own)]);
    al.onSnapshot([]);
    al.onSnapshot([]);
    expect(al.active()).not.toBeNull(); // reinício da Steam ao se atualizar não conta
    al.onSnapshot([ownProc(own)]);
    al.onSnapshot([]);
    al.onSnapshot([]);
    const done = new Promise((ok) => al.once('finished', ok));
    al.onSnapshot([]);
    await done;
    expect(regGet(KEY, 'AutoLoginUser')?.data).toBe('principal');
  });

  it('jogo fechado: espera a folga antes de fechar a Steam do launcher', () => {
    const { own, stateFile } = withState('jogo');
    let running = true;
    const al = new AccountLauncher(own, stateFile, () => running);
    const t0 = Date.now();
    al.onSnapshot([ownProc(own)], t0);
    running = false;
    al.onSnapshot([ownProc(own)], t0 + 5000);
    al.onSnapshot([ownProc(own)], t0 + 15000);
    // ainda dentro da folga de 20 s: nada acontece
    expect((al as any).shuttingDown).toBe(false);
    running = true; // o jogo reabriu (launcher → jogo)
    al.onSnapshot([ownProc(own)], t0 + 18000);
    running = false;
    al.onSnapshot([ownProc(own)], t0 + 25000);
    expect((al as any).shuttingDown).toBe(false);
    // o fechamento de verdade chama steam.exe -shutdown, que não roda no teste
  });
});
