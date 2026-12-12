import { describe, expect, it } from 'vitest';
import { Db } from '../src/main/db';
import { GameMatcher, isTooBroad, parseProcessSnapshot } from '../src/main/watcher/matcher';
import { MIN_SESSION_MS, PlaytimeTracker } from '../src/main/watcher/processWatcher';

const MIN = 60_000;

function setup() {
  const db = new Db(':memory:');
  const steamGame = db.insertGame({ name: 'Hades', source: 'steam', installDir: 'C:\\Program Files\\Steam\\steamapps\\common\\Hades', steamAppId: 1145360 });
  const repack = db.insertGame({ name: 'GTA IV', source: 'pasta', installDir: 'D:\\Jogos\\GTA-IV', exePath: 'D:\\Jogos\\GTA-IV\\Grand Theft Auto IV\\GTAIV.exe' });
  const tracker = new PlaytimeTracker(db, () => ['D:\\Jogos']);
  return { db, steamGame, repack, tracker };
}

const proc = (path: string, name = path.split('\\').pop()!.replace(/\.exe$/i, '')) => ({ pid: 1, name, path });

describe('identificação de jogos rodando', () => {
  it('casa pelo caminho dentro da pasta do jogo, sem diferenciar maiúsculas', () => {
    const m = new GameMatcher([{ id: 1, installDir: 'D:\\Jogos\\GTA-IV', exePath: null }]);
    expect([...m.match([proc('d:\\jogos\\gta-iv\\Grand Theft Auto IV\\GTAIV.exe')])]).toEqual([1]);
    expect(m.match([proc('D:\\Jogos\\GTA-IV2\\x.exe')]).size).toBe(0);
  });

  it('processo sem caminho (elevado) casa pelo nome do exe', () => {
    const m = new GameMatcher([{ id: 7, installDir: 'D:\\Jogos\\X', exePath: 'D:\\Jogos\\X\\Jogo.exe' }]);
    expect([...m.match([{ pid: 2, name: 'Jogo', path: '' }])]).toEqual([7]);
  });

  it('não usa pastas largas demais', () => {
    expect(isTooBroad('C:\\')).toBe(true);
    expect(isTooBroad('C:\\Program Files\\Steam\\steamapps\\common')).toBe(true);
    expect(isTooBroad('C:\\Users\\Lucas\\Desktop')).toBe(true);
    expect(isTooBroad('D:\\Jogos', ['D:\\Jogos'])).toBe(true);
    expect(isTooBroad('D:\\Jogos\\GTA-IV', ['D:\\Jogos'])).toBe(false);
    const m = new GameMatcher([{ id: 3, installDir: 'C:\\Users\\Lucas\\Desktop', exePath: null }]);
    expect(m.match([proc('C:\\Users\\Lucas\\Desktop\\qualquer.exe')]).size).toBe(0);
  });

  it('lê a saída do script de processos', () => {
    expect(parseProcessSnapshot('10|GTAIV|D:\\Jogos\\GTAIV.exe\t11|System|')).toEqual([
      { pid: 10, name: 'GTAIV', path: 'D:\\Jogos\\GTAIV.exe' },
      { pid: 11, name: 'System', path: '' },
    ]);
  });
});

describe('sessões e horas', () => {
  it('conta jogo aberto por fora (Steam) e aparece nas horas e nas 2 semanas', () => {
    const { db, steamGame, tracker } = setup();
    const t0 = Date.now() - 3 * 3600_000;
    const hades = proc('C:\\Program Files\\Steam\\steamapps\\common\\Hades\\x64\\Hades.exe');
    for (let t = t0; t <= t0 + 90 * MIN; t += 5000) tracker.tick([hades], t);
    tracker.tick([], t0 + 90 * MIN + 5000);
    const g = db.getGame(steamGame)!;
    expect(g.playtimeSeconds).toBeGreaterThanOrEqual(90 * 60);
    expect(g.playtimeSeconds).toBeLessThan(91 * 60);
    expect(g.recentSeconds).toBe(g.playtimeSeconds);
    expect(db.sessions(steamGame)[0].source).toBe('vigia');
  });

  it('jogo aberto pelo launcher fica marcado como launcher', () => {
    const { db, repack, tracker } = setup();
    tracker.launchedByUs.add(repack);
    const t0 = Date.now() - 3600_000;
    tracker.tick([proc('D:\\Jogos\\GTA-IV\\Grand Theft Auto IV\\GTAIV.exe')], t0);
    tracker.tick([proc('D:\\Jogos\\GTA-IV\\Grand Theft Auto IV\\GTAIV.exe')], t0 + 10 * MIN);
    tracker.tick([], t0 + 10 * MIN + 5000);
    expect(db.sessions(repack)[0].source).toBe('launcher');
  });

  it('descarta sessões curtas demais', () => {
    const { db, repack, tracker } = setup();
    const t0 = Date.now();
    tracker.tick([proc('D:\\Jogos\\GTA-IV\\GTAIV.exe')], t0);
    tracker.tick([], t0 + MIN_SESSION_MS - 10_000);
    expect(db.sessions(repack)).toHaveLength(0);
  });

  it('reaberturas em menos de 2 minutos viram uma sessão só', () => {
    const { db, repack, tracker } = setup();
    const t0 = Date.now() - 3600_000;
    const p = proc('D:\\Jogos\\GTA-IV\\GTAIV.exe');
    tracker.tick([p], t0);
    tracker.tick([p], t0 + 5 * MIN);
    tracker.tick([], t0 + 5 * MIN + 5000);
    tracker.tick([p], t0 + 6 * MIN);
    tracker.tick([p], t0 + 10 * MIN);
    tracker.tick([], t0 + 10 * MIN + 5000);
    const s = db.sessions(repack);
    expect(s).toHaveLength(1);
    expect(s[0].end - s[0].start).toBe(10 * MIN);
  });

  it('últimas 2 semanas só conta o que está dentro da janela', () => {
    const { db, repack } = setup();
    const now = Date.now();
    const old = now - 20 * 24 * 3600_000;
    db.sql.prepare('INSERT INTO sessions(game_id, start, end, source) VALUES(?, ?, ?, ?)').run(repack, old, old + 2 * 3600_000, 'vigia');
    db.sql.prepare('INSERT INTO sessions(game_id, start, end, source) VALUES(?, ?, ?, ?)').run(repack, now - 3600_000, now, 'vigia');
    const g = db.getGame(repack)!;
    expect(g.playtimeSeconds).toBe(3 * 3600);
    expect(g.recentSeconds).toBe(3600);
  });

  it('gráfico por dia divide sessões na meia-noite', () => {
    const { db, repack } = setup();
    const mid = new Date(); mid.setHours(0, 0, 0, 0);
    db.sql.prepare('INSERT INTO sessions(game_id, start, end, source) VALUES(?, ?, ?, ?)').run(repack, mid.getTime() - 30 * MIN, mid.getTime() + 45 * MIN, 'vigia');
    const d = db.daily(repack, 2, mid.getTime() + 60 * MIN);
    expect(d.map((x) => x.seconds)).toEqual([30 * 60, 45 * 60]);
  });

  it('dados importados não contam duas vezes as sessões do vigia', async () => {
    const { db, steamGame } = setup();
    const { LibraryService, importedKeyForSteamAccount } = await import('../src/main/library/service');
    const lib = new LibraryService(db, '');
    const now = Date.now();
    db.sql.prepare('INSERT INTO sessions(game_id, start, end, source) VALUES(?, ?, ?, ?)').run(steamGame, now - 3600_000, now, 'vigia');
    // a Steam já soma a hora que o vigia registrou: 10h no total
    db.setSetting('mainSteamAccount', '76561198000000001');
    db.patchRaw(steamGame, { steam_owner: '76561198000000001' });
    db.mergeImported({ key: importedKeyForSteamAccount('76561198000000001', 1145360), seconds: 10 * 3600, lastPlayed: now, favorite: false, completed: false, coverFile: null });
    lib.recomputeImported(steamGame);
    const g = db.getGame(steamGame)!;
    expect(g.playtimeSeconds).toBe(10 * 3600);
    // recalcular de novo não muda nada
    lib.recomputeImported(steamGame);
    expect(db.getGame(steamGame)!.playtimeSeconds).toBe(10 * 3600);
  });

  it('conta comprada: ignora as horas da Steam e usa as do Playnite; ajuste manual vence', async () => {
    const { db, steamGame } = setup();
    const { LibraryService, importedKeyForSteam, importedKeyForSteamAccount } = await import('../src/main/library/service');
    const lib = new LibraryService(db, '');
    db.setSetting('mainSteamAccount', '76561198000000001');
    db.patchRaw(steamGame, { steam_owner: '76561198000000999' }); // conta comprada
    db.mergeImported({ key: importedKeyForSteamAccount('76561198000000999', 1145360), seconds: 105 * 3600, lastPlayed: null, favorite: false, completed: false, coverFile: null });
    db.mergeImported({ key: importedKeyForSteam(1145360), seconds: 20 * 3600, lastPlayed: null, favorite: false, completed: false, coverFile: null });
    lib.recomputeImported(steamGame);
    expect(db.getGame(steamGame)!.playtimeSeconds).toBe(20 * 3600);
    // se o usuário disser que é a conta principal, as horas da Steam dela passam a valer
    db.setSetting('mainSteamAccount', '76561198000000999');
    lib.recomputeImported(steamGame);
    expect(db.getGame(steamGame)!.playtimeSeconds).toBe(105 * 3600);
    db.patchRaw(steamGame, { playtime_manual: 22 * 3600 });
    lib.recomputeImported(steamGame);
    expect(db.getGame(steamGame)!.playtimeSeconds).toBe(22 * 3600);
  });
});
