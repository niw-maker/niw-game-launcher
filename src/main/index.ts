// Processo principal: janela, bandeja, vigia de processos e IPC.
import { homedir } from 'node:os';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, net, Notification, protocol, shell, Tray } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Game, LauncherEvent, Settings } from '@shared/types';
import { Db } from './db';
import { LibraryService } from './library/service';
import { PlaytimeTracker, ProcessWatcher } from './watcher/processWatcher';
import { DEFAULT_PLAYNITE, importPlaynite, importSteamPlaytime } from './import/importers';
import { searchSteamStore } from './metadata/steamStore';
import { OwnSteam } from './steam/ownSteam';
import { AccountLauncher } from './steam/accountLauncher';
import { SteamService } from './steam/steamService';
import { setupSaves } from './savesIpc';
import { setupStore } from './storeIpc';
import { initLog, write as logWrite } from './log';
import { addDefenderExclusions, isCovered, readDefenderExclusions } from './defender';
import { buildIssueUrl, type FeedbackInput } from './feedback';
import { NiwInput } from './controller/niwInput';
import { AnexadorOverlay } from './controller/anexar';
import { CamadaVulkan } from './controller/camadaVulkan';
import { iniciaCanoOverlay } from './overlayCano';
import { Escala } from './escala';
import { perguntaVsr } from './perguntaVsr';
import { setExeWrapper } from './launch';
import { appKey, TagService } from './tags';
import { AccountGames } from './steam/accountGames';
import { checkForUpdate, corrigeAtalhos, createShortcuts, downloadAndInstall, portableExe } from './updater';
import type { DesinstalarOpcoes, DesinstalarResultado, MetadataCandidate, OverlayModo, RestoItem, SaveAlerta, UpdateInfo } from '@shared/types';
import type { GameRow } from './db';
import { credenciaisEmbutidas, Igdb } from './metadata/igdb';
import { readLibraryFolders } from './steam/steamLibrary';
import { ambientePadrao, apagarRestos, chaveExiste, lerEntradasDesinstalacao, procurarRestos, type Contexto, type JogoParaDesinstalar } from './uninstall';

// NIWGL_DATA: pasta de dados alternativa (testes). NIWGL_SNAPSHOT: pasta onde o modo de teste salva
// imagens renderizadas da própria página (fora da tela, sem capturar a tela do usuário).
app.setPath('userData', process.env.NIWGL_DATA || join(app.getPath('appData'), 'NiwGameLauncher'));
const SNAPSHOT_DIR = process.env.NIWGL_SNAPSHOT || null;
// Identificador do app na barra de tarefas. Fora do pacote (electron.exe de desenvolvimento/testes) usa outro:
// o Electron cria um "Electron.lnk" no Menu Iniciar com esse identificador para as notificações, e com o mesmo
// identificador o Windows passava a mostrar o ícone de átomo do Electron no botão do launcher de verdade.
const APP_ID = app.isPackaged ? 'com.niw.gamelauncher' : 'com.niw.gamelauncher.dev';
app.setAppUserModelId(APP_ID);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

protocol.registerSchemesAsPrivileged([{ scheme: 'niwimg', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const DATA = app.getPath('userData');
initLog(join(DATA, 'logs'));
const IMAGES = join(DATA, 'imagens');
mkdirSync(IMAGES, { recursive: true });
const SCRIPTS = app.isPackaged ? join(process.resourcesPath, 'scripts') : join(app.getAppPath(), 'resources', 'scripts');
const START_HIDDEN = process.argv.includes('--minimizado');

const db = new Db(join(DATA, 'biblioteca.db'));
const library = new LibraryService(db, IMAGES);
const tracker = new PlaytimeTracker(db, () => library.watchedFolders());
const accounts = new AccountLauncher(new OwnSteam(join(DATA, 'steam-contas')), join(DATA, 'sessao-conta.json'), (id) => tracker.runningIds().includes(id));
const steam = new SteamService(db, library, accounts);
const tags = new TagService(db);
const accountGames = new AccountGames(db, () => [library.steamPath(), accounts.own.dir].filter((x): x is string => !!x));
let savesApi: ReturnType<typeof setupSaves> | null = null;
let storeApi: ReturnType<typeof setupStore> | null = null;
let anexador: AnexadorOverlay | null = null; // overlay em jogos abertos por fora (Steam…)
const watcher = new ProcessWatcher(join(SCRIPTS, 'process-watch.ps1'), (procs) => {
  tracker.tick(procs);
  void anexador?.tick(tracker.processos);
  accounts.onSnapshot(procs);
});

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let lastUpdate: UpdateInfo | null = null;

const DEFAULT_SETTINGS: Settings = {
  watchedFolders: [],
  steamPath: null,
  steamGridDbKey: null,
  startWithWindows: true,
  startMinimized: true,
  closeToTray: true,
  playnitePath: null,
};

function getSettings(): Settings {
  const s = {} as Settings;
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) (s as any)[k] = db.getSetting(k, DEFAULT_SETTINGS[k]);
  return s;
}

function applyLoginItem(s: Settings) {
  // em desenvolvimento e nos testes (pasta de dados alternativa) não registra no Windows
  if (!app.isPackaged || process.env.NIWGL_DATA) return;
  // o .exe portátil se extrai numa pasta temporária a cada abertura: registra o .exe original
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  app.setLoginItemSettings({ openAtLogin: s.startWithWindows, path: exe, args: s.startMinimized ? ['--minimizado'] : [] });
}

function send(e: LauncherEvent) {
  win?.webContents.send('launcher:event', e);
}

function withRunning(g: Game | null): Game | null {
  if (!g) return g;
  g.running = tracker.runningIds().includes(g.id);
  return g;
}

/**
 * Ícone em arquivo de verdade (fora do app.asar): o Windows lê dele o ícone do botão na barra de tarefas.
 * Dentro do pacote compactado ele não consegue, e o botão ficava em branco.
 */
function iconeIco(): string {
  const fora = join(process.resourcesPath, 'icon.ico');
  return app.isPackaged && existsSync(fora) ? fora : join(app.getAppPath(), 'build', 'icon.ico');
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 860,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#0f1218',
    title: 'Niw Game Launcher',
    icon: iconeIco(),
    autoHideMenuBar: true,
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.cjs'), sandbox: false, contextIsolation: true, offscreen: !!SNAPSHOT_DIR },
  });
  // ícone e "abrir de novo" do botão da barra de tarefas, sem depender de atalho nem do cache de ícones do Windows
  if (process.platform === 'win32') {
    const exe = portableExe() ?? process.execPath;
    win.setAppDetails({ appId: APP_ID, appIconPath: iconeIco(), appIconIndex: 0, relaunchCommand: `"${exe}"`, relaunchDisplayName: 'Niw Game Launcher' });
  }
  win.once('ready-to-show', () => { if (!START_HIDDEN && !SNAPSHOT_DIR) win?.show(); });
  win.on('close', (ev) => {
    if (!quitting && getSettings().closeToTray) { ev.preventDefault(); win?.hide(); }
  });
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => { void shell.openExternal(url); return { action: 'deny' }; });
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL);
  else void win.loadFile(join(__dirname, '../renderer/index.html'));
}

function showWindow() {
  if (!win) createWindow();
  win!.show();
  if (win!.isMinimized()) win!.restore();
  win!.focus();
}

function createTray() {
  const iconPath = iconeIco();
  const img = existsSync(iconPath) ? nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 }) : nativeImage.createEmpty();
  tray = new Tray(img);
  tray.setToolTip('Niw Game Launcher');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Abrir', click: showWindow },
    { type: 'separator' },
    { label: 'Sair', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('double-click', showWindow);
}

function registerIpc() {
  ipcMain.handle('games:list', () => {
    const running = new Set(tracker.runningIds());
    return db.listGames().map((g) => ({ ...g, running: running.has(g.id) }));
  });
  ipcMain.handle('games:get', (_e, id: number) => withRunning(db.getGame(id)));
  ipcMain.handle('games:update', (_e, id: number, patch: Partial<Game>) => {
    const cols: Record<string, string | number | null> = {};
    if (patch.name !== undefined) { cols.name = patch.name; if (patch.name !== db.rawGame(id)?.name) cols.name_manual = 1; }
    if (patch.exePath !== undefined) cols.exe_path = patch.exePath;
    if (patch.args !== undefined) cols.args = patch.args;
    if (patch.workDir !== undefined) cols.work_dir = patch.workDir;
    // favorito/zerado também marcam o appid (aparece na loja e na lista da conta Steam)
    if (patch.favorite !== undefined) tags.setGameFlag(id, 'favorite', patch.favorite);
    if (patch.hidden !== undefined) cols.hidden = patch.hidden ? 1 : 0;
    if (patch.trackPlaytime !== undefined) cols.track_playtime = patch.trackPlaytime ? 1 : 0;
    if (patch.playtimeManual !== undefined) cols.playtime_manual = patch.playtimeManual;
    if (patch.completed !== undefined) tags.setGameFlag(id, 'completed', patch.completed);
    db.patchRaw(id, cols);
    if (patch.playtimeManual !== undefined) library.recomputeImported(id);
    if (patch.exePath !== undefined || patch.trackPlaytime !== undefined) tracker.rebuildIndex();
    return withRunning(db.getGame(id));
  });
  ipcMain.handle('games:remove', (_e, id: number) => { db.deleteGame(id); tracker.rebuildIndex(); });
  ipcMain.handle('ttb:get', async (_e, id: number) => {
    const r = db.rawGame(id);
    if (!igdb) return { disponivel: false, dados: null };
    if (!r) return { disponivel: true, dados: null };
    const appid = r.steam_appid ?? r.metadata_appid;
    try { return { disponivel: true, dados: await igdb.tempoParaZerar(String(r.name), appid != null ? Number(appid) : null) }; }
    catch (e: any) { return { disponivel: true, dados: null, erro: String(e?.message ?? e) }; }
  });
  ipcMain.handle('link:abrir', (_e, url: string) => {
    if (/^https:\/\/(www\.)?(howlongtobeat\.com|igdb\.com)\//i.test(url)) void shell.openExternal(url);
  });
  ipcMain.handle('desinstalar:procurar', async (_e, id: number) => {
    const r = db.rawGame(id);
    if (!r) return { itens: [], message: 'Jogo não encontrado' };
    if (tracker.runningIds().includes(id)) return { itens: [], message: 'Feche o jogo antes de desinstalar' };
    const itens = await procurarRestos(jogoParaDesinstalar(r), contextoDesinstalar(id));
    ultimaProcura.set(id, itens);
    return { itens };
  });
  ipcMain.handle('desinstalar:apagar', async (_e, id: number, op: DesinstalarOpcoes): Promise<DesinstalarResultado> => {
    const r = db.rawGame(id);
    const itens = (ultimaProcura.get(id) ?? []).filter((x) => op.ids.includes(x.id));
    if (!r) return { ok: false, apagados: 0, liberados: 0, falhas: [], message: 'Jogo não encontrado' };
    if (tracker.runningIds().includes(id)) return { ok: false, apagados: 0, liberados: 0, falhas: [], message: 'Feche o jogo antes de desinstalar' };
    // saves nunca são apagados; por garantia, também vai uma cópia para o histórico de saves do launcher
    if (savesApi) await savesApi.saves.backup(r, 'desinstalacao').then(() => savesApi?.saves.upload(r)).catch(() => undefined);
    const res = await apagarRestos(itens, contextoDesinstalar(id), (url) => void shell.openExternal(url), jogoParaDesinstalar(r));
    ultimaProcura.delete(id);
    if (op.tirarDaBiblioteca) db.deleteGame(id);
    else if (r.source !== 'steam' && r.install_dir && !existsSync(String(r.install_dir))) db.patchRaw(id, { missing: 1 });
    tracker.rebuildIndex();
    send({ type: 'library-changed' });
    return { ok: !res.falhas.length, ...res };
  });
  ipcMain.handle('games:addManual', (_e, path: string) => {
    const id = library.addManual(path);
    tracker.rebuildIndex();
    return db.getGame(id);
  });
  ipcMain.handle('dialog:exe', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: 'Jogos', extensions: ['exe', 'bat', 'cmd', 'lnk', 'url'] }] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('dialog:folder', async () => {
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  });
  ipcMain.handle('games:launch', async (_e, id: number, opts: { online?: boolean } = {}) => {
    const r = db.rawGame(id);
    if (!r) return { ok: false, message: 'Jogo não encontrado' };
    // traz o save da nuvem se lá houver um mais novo (sem travar se a rede falhar)
    if (savesApi) {
      try {
        const go = await Promise.race([
          savesApi.saves.beforeLaunch(r, savesApi.ask),
          new Promise<boolean>((ok) => setTimeout(() => ok(true), 45_000)),
        ]);
        if (!go) return { ok: false, message: 'Abertura cancelada' };
      } catch (e: any) {
        send({ type: 'toast', message: `Não consegui conferir o save na nuvem: ${e?.message ?? e}` });
      }
    }
    tracker.launchedByUs.add(id);
    const res = await steam.launch(r, !!opts.online);
    if (!res.ok) tracker.launchedByUs.delete(id);
    send({ type: 'steam-changed' });
    return res;
  });
  ipcMain.handle('games:setAccount', (_e, id: number, steamId: string | null) => {
    db.patchRaw(id, { steam_account: steamId });
    return withRunning(db.getGame(id));
  });
  ipcMain.handle('steam:status', () => steam.status());
  ipcMain.handle('steam:launcherAccount', (_e, id: string, keep: boolean) => {
    const list = new Set(db.getSetting<string[]>('contasForaDoLauncher', []));
    if (keep) list.delete(id); else list.add(id);
    db.setSetting('contasForaDoLauncher', [...list]);
    send({ type: 'steam-changed' });
    return steam.status();
  });
  // jogos de cada conta: a principal ou as do launcher (lista da conta + instalados), com horas e estado
  ipcMain.handle('steam:library', (_e, scope: 'principal' | 'launcher') => {
    const st = steam.status();
    const main = st.accounts.find((a) => a.isMainAccount);
    const ids = scope === 'principal' ? [main?.steamId64 ?? 'principal', 'principal'] : st.accounts.filter((a) => a.inLauncher).map((a) => a.steamId64);
    const label = (id: string) => { const a = st.accounts.find((x) => x.steamId64 === id); return a ? (a.personaName || a.accountName) : id === 'principal' ? 'principal' : id; };
    const games = db.listGames().filter((g) => g.source === 'steam' && g.steamAppId != null);
    const byApp = new Map(games.map((g) => [g.steamAppId!, g]));
    const seen = new Set<number>();
    const out = accountGames.list(ids).filter((r) => !seen.has(r.appId) && seen.add(r.appId)).map((r) => {
      const g = byApp.get(r.appId);
      return { appId: r.appId, name: g?.name ?? r.name, installed: !!g && !g.missing, gameId: g?.id ?? null, playtimeSeconds: g?.playtimeSeconds ?? 0, steamId: r.steamId, account: label(r.steamId), origin: r.origin };
    });
    // instalados dessas contas que ainda não estão na lista
    for (const g of games) {
      const owner = g.steamAccount ?? g.steamOwner;
      const mine = scope === 'principal' ? (!owner || owner === main?.steamId64) : (!!owner && ids.includes(owner));
      if (!mine || seen.has(g.steamAppId!)) continue;
      seen.add(g.steamAppId!);
      out.push({ appId: g.steamAppId!, name: g.name, installed: !g.missing, gameId: g.id, playtimeSeconds: g.playtimeSeconds, steamId: owner ?? '', account: label(owner ?? ''), origin: 'instalado' });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  });
  ipcMain.handle('accgames:info', () => ({ linked: accountGames.linked(), counts: accountGames.counts() }));
  ipcMain.handle('accgames:login', async () => {
    try {
      const r = await accountGames.login(win);
      send({ type: 'steam-changed' });
      const a = steam.status().accounts.find((x) => x.steamId64 === r.steamId);
      return { ok: true, message: `${a ? a.personaName || a.accountName : r.steamId}: ${r.count} jogos na lista` };
    } catch (e: any) { return { ok: false, message: String(e?.message ?? e) }; }
  });
  ipcMain.handle('accgames:refresh', async (_e, id: string) => {
    try { const n = await accountGames.refresh(id); send({ type: 'steam-changed' }); return { ok: true, message: `${n} jogos na lista` }; } catch (e: any) { return { ok: false, message: String(e?.message ?? e) }; }
  });
  ipcMain.handle('accgames:forget', (_e, id: string) => { accountGames.forget(id); send({ type: 'steam-changed' }); });
  ipcMain.handle('tags:list', () => tags.list());
  ipcMain.handle('tags:create', (_e, n: string, c: string | null) => tags.create(n, c));
  ipcMain.handle('tags:remove', (_e, id: number) => { const r = tags.remove(id); send({ type: 'library-changed' }); return r; });
  ipcMain.handle('tags:set', (_e, k: string, t: number, on: boolean, name?: string) => {
    tags.set(k, t, on);
    if (name && k.startsWith('app:')) tags.rememberName(Number(k.slice(4)), name);
    send({ type: 'library-changed' });
  });
  ipcMain.handle('tags:appNames', () => tags.appNames());
  ipcMain.handle('tags:all', () => tags.all());
  ipcMain.handle('tags:appFlag', (_e, a: number, f: 'favorite' | 'completed', on: boolean, name?: string) => {
    tags.setAppFlag(a, f, on);
    if (name) tags.rememberName(a, name);
    send({ type: 'library-changed' });
  });
  // jogos da conta principal (lista do Playnite) + os instalados, com horas
  ipcMain.handle('steam:owned', () => {
    const games = db.listGames().filter((g) => g.source === 'steam' && g.steamAppId != null);
    const main = library.mainSteamAccount();
    const byApp = new Map(games.map((g) => [g.steamAppId!, g]));
    const owned = db.sql.prepare('SELECT * FROM steam_owned ORDER BY name COLLATE NOCASE').all() as any[];
    const out = owned.map((o) => {
      const g = byApp.get(Number(o.appid));
      return { appId: Number(o.appid), name: String(o.name), family: !!o.family, installed: !!g && !g.missing, gameId: g?.id ?? null, playtimeSeconds: g?.playtimeSeconds ?? 0 };
    });
    // instalados da conta principal que não estavam na lista do Playnite
    for (const g of games) {
      if (out.some((o) => o.appId === g.steamAppId)) continue;
      if (main && g.steamOwner && g.steamOwner !== main) continue;
      out.push({ appId: g.steamAppId!, name: g.name, family: false, installed: !g.missing, gameId: g.id, playtimeSeconds: g.playtimeSeconds });
    }
    return out.sort((a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name, 'pt-BR'));
  });
  ipcMain.handle('steam:install', async (_e, appId: number) => { await shell.openExternal(`steam://install/${appId}`); });
  ipcMain.handle('steam:setMain', (_e, id: string) => {
    db.setSetting('mainSteamAccount', id);
    // lista que veio do Playnite antes de escolher a conta principal
    db.sql.prepare("UPDATE OR IGNORE account_games SET steam_id = ? WHERE steam_id = 'principal'").run(id);
    library.recomputeAll();
    send({ type: 'steam-changed' });
    return steam.status();
  });
  ipcMain.handle('steam:prepare', () => {
    const main = library.steamPath();
    if (!main) throw new Error('Steam principal não encontrada');
    accounts.own.prepare(main);
    return steam.status();
  });
  ipcMain.handle('steam:login', async () => {
    const main = library.steamPath();
    if (!main) return { ok: false, message: 'Steam principal não encontrada' };
    if (!accounts.own.isPrepared()) accounts.own.prepare(main);
    try {
      await accounts.openLogin(main);
      send({ type: 'steam-changed' });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  });
  ipcMain.handle('steam:remove', (_e, steamId: string) => {
    if (accounts.active()) throw new Error('Feche a Steam do launcher antes de remover uma conta');
    accounts.own.removeAccount(steamId);
    return steam.status();
  });
  ipcMain.handle('games:openFolder', (_e, id: number) => {
    const r = db.rawGame(id);
    const dir = (r?.install_dir ?? r?.work_dir) as string | undefined;
    if (dir) void shell.openPath(dir);
  });
  ipcMain.handle('games:sessions', (_e, id: number) => db.sessions(id));
  ipcMain.handle('games:daily', (_e, id: number, days: number) => db.daily(id, days));
  // Steam primeiro; depois a IGDB (jogos de qualquer plataforma: console, ports, emulador)
  ipcMain.handle('meta:search', async (_e, term: string): Promise<MetadataCandidate[]> => {
    const [steam, ig] = await Promise.all([
      searchSteamStore(term).catch(() => [] as MetadataCandidate[]),
      igdb ? igdb.buscarCandidatos(term).catch(() => []) : Promise.resolve([]),
    ]);
    return [...steam.map((r) => ({ ...r, fonte: 'steam' as const })), ...ig.map((g) => ({ appId: g.id, name: g.name, image: g.image, fonte: 'igdb' as const, plataformas: g.plataformas, ano: g.ano }))];
  });
  ipcMain.handle('meta:apply', async (_e, id: number, appId: number, fonte: 'steam' | 'igdb' = 'steam') => {
    // escolhido pelo usuário: troca também o nome pelo oficial
    if (fonte === 'igdb') await library.applyMetadataIgdb(id, appId, true);
    else await library.applyMetadata(id, appId, true);
    return withRunning(db.getGame(id));
  });
  ipcMain.handle('meta:refresh', () => library.fetchMissingMetadata());
  ipcMain.handle('settings:get', () => getSettings());
  ipcMain.handle('settings:set', (_e, patch: Partial<Settings>) => {
    for (const [k, v] of Object.entries(patch)) db.setSetting(k, v);
    const s = getSettings();
    if (patch.watchedFolders) { library.startWatching(); void Promise.resolve().then(() => library.rescan()); }
    if (patch.startWithWindows !== undefined || patch.startMinimized !== undefined) applyLoginItem(s);
    return s;
  });
  ipcMain.handle('library:rescan', () => { const r = library.rescan(); tracker.rebuildIndex(); return r; });
  ipcMain.handle('import:playnite', async () => {
    const r = await importPlaynite(db, library, getSettings().playnitePath || DEFAULT_PLAYNITE, join(SCRIPTS, 'playnite-export.ps1'));
    tracker.rebuildIndex();
    return r;
  });
  ipcMain.handle('import:steam', () => importSteamPlaytime(db, library));
  // Niw Input (controle próprio, sem Steam)
  const niwInput = new NiwInput(db, app.isPackaged ? join(process.resourcesPath, 'niwinput') : join(app.getAppPath(), 'resources', 'niwinput'), join(DATA, 'logs', 'niwinput'));
  setExeWrapper((r, exe, args, cwd) => niwInput.wrap(r, exe, args, cwd));
  anexador = new AnexadorOverlay(db, niwInput, app.isPackaged ? join(process.resourcesPath, 'niwinput') : join(app.getAppPath(), 'resources', 'niwinput'), join(DATA, 'logs', 'niwinput'));
  // menu do overlay dentro do jogo: backup do save pedido pelo Shift+F1
  // upscale com IA pedido pelo menu do jogo (Niw Escala)
  const escala = new Escala({ exe: join(app.isPackaged ? join(process.resourcesPath, 'niwinput') : join(app.getAppPath(), 'resources', 'niwinput'), 'x64', 'niwescala.exe'), logDir: join(DATA, 'logs', 'niwinput'), pergunta: perguntaVsr });
  app.on('before-quit', () => escala.paraTudo());
  iniciaCanoOverlay(async (id) => {
    const r = db.rawGame(id);
    if (!r) return 'Jogo não encontrado na biblioteca';
    if (!savesApi) return 'Os saves ainda não estão configurados no launcher';
    const res = await savesApi.saves.backup(r, 'manual');
    if (res.status === 'sem-save') return 'Save não encontrado: informe a pasta do save no launcher';
    if (res.status === 'sem-mudanca') return 'O save não mudou desde o último backup';
    void savesApi.saves.upload(r).catch(() => undefined);
    return 'Backup feito! Enviando para o Drive e o servidor';
  }, undefined, (pos) => {
    // canto do contador escolhido no menu do jogo: vale para os próximos (e para a camada Vulkan)
    niwInput.setOverlay({ pos: pos as 0 | 1 | 2 | 3 });
    void camadaVk.atualizar();
  }, (p) => (p.liga ? escala.liga(p.id, p.pid, p.quadros) : Promise.resolve(escala.desliga(p.pid))), (p) => {
    // "Abrir este jogo sempre assim" (menu Shift+F1): guarda ou esquece o que o jogo abre sozinho
    if (!db.rawGame(p.id)) return;
    niwInput.setLembrar(p.id, p.lembrar);
    void camadaVk.atualizar();
  });
  // Vulkan em jogos abertos pela Steam: a camada registrada no Windows, só nos jogos permitidos
  const camadaVk = new CamadaVulkan(db, niwInput, anexador, app.isPackaged ? join(process.resourcesPath, 'niwinput') : join(app.getAppPath(), 'resources', 'niwinput'), join(DATA, 'logs', 'niwinput'));
  setTimeout(() => void camadaVk.atualizar(), 20_000);
  setInterval(() => void camadaVk.atualizar(), 30 * 60_000);
  ipcMain.handle('niwinput:status', (_e, id: number) => { const r = db.rawGame(id); return r ? niwInput.status(r) : null; });
  ipcMain.handle('niwinput:setModo', (_e, id: number, modo) => { niwInput.setModo(id, modo); const r = db.rawGame(id); return r ? niwInput.status(r) : null; });
  ipcMain.handle('niwinput:padrao', () => niwInput.padrao());
  ipcMain.handle('niwinput:semOverlay', (_e, v?: boolean) => { if (typeof v === 'boolean') niwInput.setSemOverlay(v); return niwInput.semOverlay(); });
  ipcMain.handle('overlay:config', (_e, v) => { if (v) { niwInput.setOverlay(v); void camadaVk.atualizar(); } return niwInput.overlay(); });
  ipcMain.handle('overlay:jogo', (_e, id: number) => { const r = db.rawGame(id); return r ? niwInput.overlayEstado(r) : null; });
  ipcMain.handle('overlay:jogoSet', (_e, id: number, v: { modo?: OverlayModo; esquecer?: true }) => {
    const r = db.rawGame(id);
    if (!r) return null;
    if (v.modo) niwInput.setOverlayModo(id, v.modo);
    if (v.esquecer) niwInput.setLembrar(id, null);
    void camadaVk.atualizar();
    return niwInput.overlayEstado(r);
  });
  ipcMain.handle('niwinput:setPadrao', (_e, v) => { niwInput.setPadrao(v); return niwInput.padrao(); });
  ipcMain.handle('niwinput:teste', (_e, acao: 'iniciar' | 'parar' | 'vibrar') => {
    try {
      if (acao === 'iniciar') niwInput.testeIniciar((leitura) => send({ type: 'niwinput-teste', leitura }));
      else if (acao === 'vibrar') niwInput.testeVibrar();
      else niwInput.testeParar();
      return { ok: true };
    } catch (e: any) { return { ok: false, message: String(e?.message ?? e) }; }
  });
  app.on('before-quit', () => niwInput.testeParar());
  ipcMain.handle('feedback:send', async (_e, input: FeedbackInput) => { await shell.openExternal(buildIssueUrl(input, join(DATA, 'logs'))); });
  ipcMain.handle('defender:list', async () => (await defenderCovered()).covered);
  ipcMain.handle('defender:add', async (_e, path: string) => {
    const res = await addDefenderExclusions([path]);
    if (res.ok) db.setSetting('defenderExcecoes', [...new Set([...db.getSetting<string[]>('defenderExcecoes', []), path])]);
    return res;
  });
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.handle('update:check', async () => {
    try { lastUpdate = await checkForUpdate(); return { info: lastUpdate }; } catch (e: any) { return { error: String(e?.message ?? e) }; }
  });
  ipcMain.handle('update:install', async () => {
    try {
      const info = lastUpdate ?? await checkForUpdate();
      if (!info.available) return { ok: false, message: 'Você já está na versão mais nova' };
      quitting = true;
      await downloadAndInstall(info, (pct) => send({ type: 'update-progress', progress: pct }));
      return { ok: true };
    } catch (e: any) {
      quitting = false;
      return { ok: false, message: String(e?.message ?? e) };
    }
  });
  ipcMain.handle('app:shortcuts', (_e, w: { desktop: boolean; startMenu: boolean }) => createShortcuts(w));
}

const ultimaProcura = new Map<number, RestoItem[]>();
// tempo para zerar (IGDB): só existe se a build tiver as chaves
const credIgdb = credenciaisEmbutidas();
const igdb = credIgdb ? new Igdb(credIgdb, { get: (k, p) => db.getSetting(k, p), set: (k, v) => db.setSetting(k, v) }) : null;

function jogoParaDesinstalar(r: GameRow): JogoParaDesinstalar {
  const loc = savesApi?.saves.locate(r);
  const appId = r.steam_appid ?? r.metadata_appid;
  return {
    nome: String(r.name), fonte: String(r.source),
    pasta: (r.install_dir as string) ?? null, exe: (r.exe_path as string) ?? null,
    steamAppId: appId != null ? Number(appId) : null,
    saves: loc?.patterns ?? [], savesRegistro: loc?.registry ?? [],
  };
}

function contextoDesinstalar(id: number): Contexto {
  const steam = library.steamPath();
  const protegidas = [
    ...library.watchedFolders(), DATA, app.getPath('userData'), dirname(portableExe() ?? process.execPath),
    join(documentsDir(), 'NiwGameLauncher', 'Saves guardados'),
    ...(steam ? readLibraryFolders(steam) : []), ...(accounts.own.dir ? [accounts.own.dir] : []),
  ];
  const outrosJogos = db.rawGames().filter((g) => Number(g.id) !== id && g.install_dir && !g.missing).map((g) => String(g.install_dir));
  return {
    amb: ambientePadrao(documentsDir()), protegidas, outrosJogos,
    pastaSavesGuardados: join(documentsDir(), 'NiwGameLauncher', 'Saves guardados'),
    alvoAtalho: (lnk) => { try { return lnk.toLowerCase().endsWith('.lnk') ? shell.readShortcutLink(lnk).target : null; } catch { return null; } },
    entradasDesinstalacao: lerEntradasDesinstalacao,
    chaveExiste,
  };
}

/** Primeira vez: traz tudo o que já existe (Playnite, Steam, pasta de repacks). */
async function firstRun() {
  if (db.getSetting('firstRunDone', false)) return;
  // a pasta de repacks antiga (launcher anterior) vale se existir; senão entra a padrão em Documentos
  const old = join(documentsDir(), 'meu launcher jogos', 'jogoshydra');
  if (existsSync(old)) db.setSetting('watchedFolders', [old]);
  ensureRepacksFolder();
  library.rescan();
  try { await importPlaynite(db, library, DEFAULT_PLAYNITE, join(SCRIPTS, 'playnite-export.ps1')); } catch (e) { console.error('[playnite]', e); }
  importSteamPlaytime(db, library);
  db.setSetting('firstRunDone', true);
  db.setSetting('importV2', true);
  tracker.rebuildIndex();
  send({ type: 'library-changed' });
}

app.on('second-instance', showWindow);

app.whenReady().then(async () => {
  protocol.handle('niwimg', (req) => {
    const p = decodeURIComponent(new URL(req.url).pathname.replace(/^\//, ''));
    return net.fetch(pathToFileURL(p).toString());
  });
  registerIpc();
  library.setIgdb(igdb);
  savesApi = setupSaves(db, DATA, () => [library.steamPath(), accounts.own.dir].filter((x): x is string => !!x), () => win, app.isPackaged ? join(process.resourcesPath, 'bin') : join(app.getAppPath(), 'resources', 'bin'));
  storeApi = setupStore(db, () => win, (type, message) => send({ type, message }), (p) => {
    const w = db.getSetting<string[]>('watchedFolders', []);
    if (!w.some((x) => x.toLowerCase() === p.toLowerCase())) {
      db.setSetting('watchedFolders', [...w, p]);
      library.startWatching();
      library.rescan();
    }
  });
  // download terminado numa pasta vigiada: escaneia para o jogo aparecer na biblioteca
  storeApi.downloader.on('done', () => setTimeout(() => { library.rescan(); tracker.rebuildIndex(); }, 3000));
  savesApi.saves.on('toast', (m: string) => send({ type: 'toast', message: m }));
  savesApi.saves.on('changed', (id: number) => send({ type: 'saves-changed', gameId: id }));
  savesApi.saves.on('ludusavi', () => send({ type: 'ludusavi' }));
  // save não encontrado (ou parado) depois de jogar: aviso claro, porque nada foi para a nuvem
  savesApi.saves.on('alerta', (id: number, a: SaveAlerta) => {
    const r = db.rawGame(id);
    if (!r) return;
    const msg = a.tipo === 'nao-encontrado'
      ? `${r.name}: save NÃO encontrado, nada foi guardado na nuvem. Abra o jogo no launcher e informe a pasta do save.`
      : `${r.name}: você jogou ${a.minutos} min e o save conhecido não mudou. O jogo pode salvar em outro lugar: confira no launcher.`;
    send({ type: 'toast', message: '⚠ ' + msg });
    if (Notification.isSupported()) {
      const n = new Notification({ title: 'Save não está sendo guardado', body: msg });
      n.on('click', () => { showWindow(); send({ type: 'abrir-jogo', gameId: id }); });
      n.show();
    }
  });
  savesApi.saves.on('deps', () => send({ type: 'deps' }));
  createWindow();
  createTray();
  applyLoginItem(getSettings());

  library.on('changed', () => { tracker.rebuildIndex(); send({ type: 'library-changed' }); });
  library.on('toast', (m: string) => send({ type: 'toast', message: m }));
  tracker.on('started', (id: number) => send({ type: 'game-started', gameId: id }));
  tracker.on('stopped', (id: number) => {
    send({ type: 'game-stopped', gameId: id });
    // espera o jogo terminar de gravar e faz o backup do save
    setTimeout(() => {
      const r = db.rawGame(id);
      if (r && savesApi) void savesApi.saves.afterSession(r).catch((e) => send({ type: 'toast', message: `Backup do save falhou: ${e?.message ?? e}` }));
    }, 8000);
  });
  accounts.on('status', (m: string) => send({ type: 'toast', message: m }));
  accounts.on('finished', (st: { kind: string }) => {
    send({ type: 'steam-changed' });
    send({ type: 'toast', message: st.kind === 'login' ? 'Steam do launcher fechada. As contas novas já aparecem em Contas Steam.' : 'Steam do launcher fechada e Steam principal restaurada.' });
  });

  tracker.rebuildIndex();
  watcher.start();
  library.startWatching();
  await firstRun();
  ensureRepacksFolder();
  try { accountGames.syncLocal(); } catch (e) { console.error('[contas]', e); }
  // versões antigas somavam as horas de todas as contas: reimporta separando por origem (só leitura)
  if (!db.getSetting('importV2', false)) {
    try { await importPlaynite(db, library, getSettings().playnitePath || DEFAULT_PLAYNITE, join(SCRIPTS, 'playnite-export.ps1')); } catch (e) { console.error('[playnite]', e); }
    importSteamPlaytime(db, library);
    library.recomputeAll();
    db.setSetting('importV2', true);
  }
  library.rescan();
  tracker.rebuildIndex();
  if (SNAPSHOT_DIR) void runSnapshots(SNAPSHOT_DIR);
  if (!process.env.NIWGL_DATA) {
    try { const c = corrigeAtalhos(); if (c.length) console.log('[atalhos] corrigidos:', c.join(', ')); } catch (e) { console.error('[atalhos]', e); }
    void askShortcuts().then(() => askDefender());
    // procura versão nova ao abrir, a cada 30 min e quando a janela é aberta (se a última foi há mais de 10 min)
    let ultimaChecagem = 0;
    const check = async () => {
      ultimaChecagem = Date.now();
      try {
        lastUpdate = await checkForUpdate();
        if (lastUpdate.available) {
          send({ type: 'update-available', message: `Versão ${lastUpdate.latest} disponível: clique em "Atualizar" no menu da esquerda.` });
          // aviso do Windows uma vez por versão (o launcher costuma ficar escondido na bandeja)
          if (db.getSetting('versaoAvisada', '') !== lastUpdate.latest && Notification.isSupported()) {
            db.setSetting('versaoAvisada', lastUpdate.latest);
            const n = new Notification({ title: 'Niw Game Launcher: versão nova', body: `A versão ${lastUpdate.latest} está disponível. Clique para abrir e atualizar.` });
            n.on('click', showWindow);
            n.show();
          }
          tray?.setToolTip(`Niw Game Launcher (versão ${lastUpdate.latest} disponível)`);
        }
      } catch { /* sem internet */ }
    };
    setTimeout(check, 20_000);
    setInterval(check, 30 * 60_000);
    app.on('browser-window-focus', () => { if (Date.now() - ultimaChecagem > 10 * 60_000) void check(); });
  }
});

/** Primeira abertura do .exe portátil: oferece atalhos na área de trabalho e no Menu Iniciar. */
/** Pasta Documentos; se o Windows não informar (OneDrive, perfil incomum), usa a do perfil. */
function documentsDir() {
  try { return app.getPath('documents'); } catch { return join(homedir(), 'Documents'); }
}

/** Pasta padrão de repacks: Documentos\NiwGameLauncher\Repacks (detecção de jogos + downloads da loja). */
function ensureRepacksFolder() {
  if (db.getSetting<string[]>('watchedFolders', []).length) return;
  const dir = join(documentsDir(), 'NiwGameLauncher', 'Repacks');
  mkdirSync(dir, { recursive: true });
  db.setSetting('watchedFolders', [dir]);
  library.startWatching();
}

/** Pastas vigiadas já cobertas por exceção do Defender (lidas do Windows ou adicionadas pelo launcher). */
async function defenderCovered(): Promise<{ covered: string[]; missing: string[] }> {
  const watched = db.getSetting<string[]>('watchedFolders', []);
  const known = [...(await readDefenderExclusions() ?? []), ...db.getSetting<string[]>('defenderExcecoes', [])];
  const covered = watched.filter((w) => isCovered(w, known));
  return { covered, missing: watched.filter((w) => !covered.includes(w)) };
}

/** Pergunta uma vez se quer a exceção do Defender nas pastas de repacks (o Windows pede permissão). */
async function askDefender() {
  if (db.getSetting('defenderPerguntado', false)) return;
  const folders = (await defenderCovered()).missing;
  if (!folders.length) return;
  db.setSetting('defenderPerguntado', true);
  const r = await dialog.showMessageBox({
    type: 'question',
    title: 'Niw Game Launcher',
    message: 'Adicionar exceção no Windows Defender para a pasta de repacks?',
    detail: `Repacks costumam ter arquivos que o antivírus apaga por engano no meio da instalação.\n\nPasta: ${folders.join('\n')}\n\nO Windows vai pedir permissão de administrador. Atenção: com a exceção, o Defender deixa de verificar essa pasta (inclusive na checagem que o launcher faz antes de instalar). Dá para fazer depois em Configurações → Pastas vigiadas.`,
    buttons: ['Adicionar exceção', 'Agora não'],
    defaultId: 0,
    cancelId: 1,
  });
  if (r.response !== 0) return;
  const res = await addDefenderExclusions(folders);
  if (res.ok) db.setSetting('defenderExcecoes', [...new Set([...db.getSetting<string[]>('defenderExcecoes', []), ...folders])]);
  send({ type: 'toast', message: res.message });
}

async function askShortcuts() {
  if (!portableExe() || db.getSetting('askedShortcuts', false)) return;
  db.setSetting('askedShortcuts', true);
  const r = await dialog.showMessageBox({
    type: 'question',
    title: 'Niw Game Launcher',
    message: 'Quer criar atalhos do Niw Game Launcher?',
    detail: 'Os atalhos apontam para este arquivo portátil. Se você mover o arquivo depois, crie os atalhos de novo em Configurações.',
    buttons: ['Área de trabalho e Menu Iniciar', 'Só na área de trabalho', 'Só no Menu Iniciar', 'Não criar'],
    defaultId: 0,
    cancelId: 3,
  });
  const where = [{ desktop: true, startMenu: true }, { desktop: true, startMenu: false }, { desktop: false, startMenu: true }][r.response];
  if (where) createShortcuts(where);
}

/** Modo de teste: espera os metadados, renderiza telas da própria página em PNG e sai. */
async function runSnapshots(dir: string) {
  const { writeFileSync } = await import('node:fs');
  const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  const steps = (process.env.NIWGL_SNAPSHOT_STEPS || 'biblioteca').split(',');
  const waitMeta = Number(process.env.NIWGL_SNAPSHOT_WAIT || 20000);
  await wait(waitMeta);
  mkdirSync(dir, { recursive: true });
  const shot = async (name: string) => {
    const img = await win!.webContents.capturePage();
    writeFileSync(join(dir, `${name}.png`), img.toPNG());
  };
  const js = (code: string) => win!.webContents.executeJavaScript(code);
  if (process.env.NIWGL_SNAPSHOT_JS) {
    const { readFileSync } = await import('node:fs');
    await js(readFileSync(process.env.NIWGL_SNAPSHOT_JS, 'utf8'));
  }
  for (const step of steps) {
    const [kind, arg] = step.split(':');
    if (kind === 'biblioteca') { await js(`document.querySelector('.sidebar nav button')?.click()`); }
    if (kind === 'filtro') { await js(`[...document.querySelectorAll('.sidebar nav button')].find(b => b.textContent.includes(${JSON.stringify(arg)}))?.click()`); }
    if (kind === 'jogo') { await js(`[...document.querySelectorAll('.card')].find(c => c.title.includes(${JSON.stringify(arg)}))?.click()`); }
    if (kind === 'config') { await js(`[...document.querySelectorAll('.sidebar button')].find(b => b.textContent.includes('Configura'))?.click()`); }
    if (kind === 'botao') { await js(`(() => { const bs = [...document.querySelectorAll('button')]; (bs.find(b => b.textContent.trim() === ${JSON.stringify(arg)}) ?? bs.find(b => b.textContent.includes(${JSON.stringify(arg)})))?.click(); })()`); }
    // digita no campo com o cursor (ex.: janela "Corrigir capa e dados") ou na busca da biblioteca
    if (kind === 'digitar') { await js(`(() => { const a = document.activeElement; const i = a && a.tagName === 'INPUT' ? a : document.querySelector('input.search'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, ${JSON.stringify('${arg}')}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`.replace('${arg}', arg)); }
    if (kind === 'abrir') { await js(`document.querySelector('.store-head')?.click()`); }
    if (kind === 'esperar') { await wait(Number(arg) || 0); }
    if (kind === 'rolar') { await js(`document.querySelector('.content').scrollTop = ${Number(arg) || 0}`); }
    await wait(1500);
    await shot(step.replace(/[^a-z0-9]+/gi, '_'));
  }
  const report = { games: db.listGames().length, running: tracker.runningIds(), jogos: db.listGames().filter((g) => g.playtimeSeconds > 0 || db.sessions(g.id).length).map((g) => ({ nome: g.name, exe: g.exePath, segundos: g.playtimeSeconds, recentes: g.recentSeconds, fav: g.favorite, zerado: g.completed, sessoes: db.sessions(g.id) })) };
  writeFileSync(join(dir, 'relatorio.json'), JSON.stringify({ ...report, titulo: win!.webContents.getTitle() }, null, 2));
  quitting = true;
  app.quit();
}

app.on('window-all-closed', () => { /* continua na bandeja */ });

app.on('before-quit', () => {
  quitting = true;
  void storeApi?.downloader.stopAll();
  watcher.stop();
  library.stopWatching();
  tracker.closeAll();
  // o banco não é fechado aqui: tarefas em segundo plano ainda podem usá-lo até o processo sair
  // (o SQLite em modo WAL fica íntegro mesmo assim)
  logWrite('FIM', ['saindo']);
});
