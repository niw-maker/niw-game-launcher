// Saves e nuvem: monta o motor, os destinos e os canais IPC.
// Nuvem simples: uma pasta (inclusive de rede, como \\niwzinn.local\AppData\...) e o Google Drive pelo rclone
// (login de um clique ou reaproveitando o login que o Ludusavi já fez).
import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CloudStatus } from '@shared/types';
import type { Db } from './db';
import { FolderRemote, RcloneDriveRemote } from './cloud/simpleRemotes';
import { Deps } from './deps';
import { SaveService, type ConflictChoice } from './saves/engine';
import { ManifestStore } from './saves/manifest';
import { importLudusavi, ludusaviBackupPath, ludusaviCloudPath, type LudusaviImportResult } from './saves/ludusavi';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';

/** Pasta do servidor do Lucas, vista pela rede do Windows (Samba do CasaOS). */
const DEFAULT_SERVER_PARENT = '\\\\niwzinn.local\\AppData';
const LUDUSAVI_RCLONE_CONF = join(process.env.APPDATA ?? '', 'rclone', 'rclone.conf');

export function setupSaves(db: Db, dataDir: string, storeRoots: () => string[], getWin: () => BrowserWindow | null, binDir: string) {
  const folderPath = () => db.getSetting<string | null>('nuvemPasta', null);
  // rclone: o baixado pelo launcher (%APPDATA%\NiwGameLauncher\bin), o embutido, o do launcher antigo ou o do WinGet.
  // Se não houver nenhum, o launcher baixa sozinho a versão oficial (deps.ts).
  const deps = new Deps(join(dataDir, 'bin'), () => [
    join(binDir, 'rclone.exe'),
    db.getSetting<string>('rcloneExe', ''),
    join(process.env.USERPROFILE ?? '', 'Documents', 'meu launcher jogos', 'rclone', 'rclone.exe'),
    join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', 'rclone.exe'),
  ]);
  const rcloneExe = () => deps.findRclone();
  const folder = new FolderRemote(folderPath);
  const drive = new RcloneDriveRemote(rcloneExe, join(dataDir, 'rclone.conf'));

  const manifest = new ManifestStore(join(dataDir, 'manifesto-saves.json'));
  const saves = new SaveService(db, manifest, join(dataDir, 'saves'), [folder, drive], storeRoots);

  // primeira vez: se o servidor estiver na rede, já usa a pasta dele
  // (nunca no modo de teste, NIWGL_DATA: um launcher de teste mandava cópias de saves para o servidor de verdade)
  if (!db.getSetting('nuvemPastaPerguntada', false) && !process.env.NIWGL_DATA) {
    db.setSetting('nuvemPastaPerguntada', true);
    if (!folderPath() && existsSync(DEFAULT_SERVER_PARENT)) db.setSetting('nuvemPasta', join(DEFAULT_SERVER_PARENT, 'niw-launcher-saves'));
  }

  const status = (): CloudStatus => ({
    folder: { path: folderPath(), suggested: existsSync(DEFAULT_SERVER_PARENT) ? join(DEFAULT_SERVER_PARENT, 'niw-launcher-saves') : null },
    drive: { connected: drive.configured(), rcloneFound: !!rcloneExe(), ludusaviLoginFound: existsSync(LUDUSAVI_RCLONE_CONF) },
    deps: deps.status,
  });

  const ask = async (message: string): Promise<ConflictChoice> => {
    const w = getWin();
    const opts = { type: 'question' as const, title: 'Save em conflito', message, buttons: ['Usar o da nuvem', 'Manter o deste PC', 'Cancelar'], defaultId: 0, cancelId: 2 };
    const r = w ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts);
    return (['nuvem', 'local', 'cancelar'] as const)[r.response];
  };

  const row = (id: number) => {
    const r = db.rawGame(id);
    if (!r) throw new Error('Jogo não encontrado');
    return r;
  };

  const tryRun = async (fn: () => Promise<string | void>) => {
    try { const m = await fn(); return { ok: true, message: m || undefined, status: status() }; } catch (e: any) { return { ok: false, message: String(e?.message ?? e), status: status() }; }
  };

  ipcMain.handle('saves:info', (_e, id: number, withRemote: boolean) => saves.info(row(id), withRemote));
  ipcMain.handle('saves:backup', async (_e, id: number) => {
    const r = row(id);
    const res = await saves.backup(r);
    const errors = res.status === 'sem-save' ? [] : await saves.upload(r);
    return { status: res.status, errors };
  });
  ipcMain.handle('saves:restore', async (_e, id: number, name: string) => {
    try {
      const r = row(id);
      await saves.backup(r, '_antes-de-restaurar');
      await saves.restoreVersion(r, name);
      return { ok: true };
    } catch (e: any) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  });
  ipcMain.handle('saves:addPath', async (_e, id: number) => {
    const w = getWin();
    const res = w ? await dialog.showOpenDialog(w, { title: 'Pasta onde o jogo guarda o save', properties: ['openDirectory'] }) : null;
    if (!res || res.canceled) return null;
    const r = row(id);
    const list = [...new Set([...saves.manualPaths(r), res.filePaths[0]])];
    db.patchRaw(id, { save_paths: JSON.stringify(list) });
    return saves.info(row(id), false);
  });
  ipcMain.handle('saves:procurar', async (_e, id: number) => { await saves.procurarSave(row(id)); return saves.info(row(id), false); });
  ipcMain.handle('saves:confirmarPasta', async (_e, id: number, pasta: string) => {
    saves.confirmarPasta(row(id), pasta);
    const r = row(id);
    const res = await saves.backup(r);
    if (res.status === 'feito') await saves.upload(r).catch(() => undefined);
    return saves.info(row(id), true);
  });
  ipcMain.handle('saves:ignorarAlerta', (_e, id: number, semSave?: boolean) => { saves.ignorarAlerta(row(id), !!semSave); return saves.info(row(id), false); });
  ipcMain.handle('saves:alertas', () => saves.alertas());
  ipcMain.handle('saves:removePath', (_e, id: number, p: string) => {
    db.patchRaw(id, { save_paths: JSON.stringify(saves.manualPaths(row(id)).filter((x) => x !== p)) });
    return saves.info(row(id), false);
  });
  ipcMain.handle('saves:backupAll', async () => {
    let done = 0; let withoutSave = 0; let errors = 0;
    for (const r of db.rawGames().filter((x) => !x.missing)) {
      try {
        const res = await saves.backup(r);
        if (res.status === 'sem-save') { withoutSave++; continue; }
        if ((await saves.upload(r)).length) errors++;
        done++;
      } catch { errors++; }
    }
    return { done, withoutSave, errors };
  });
  ipcMain.handle('cloud:status', () => status());
  ipcMain.handle('cloud:setFolder', async (_e, path: string | null) => {
    if (path === '') {
      const w = getWin();
      const r = w ? await dialog.showOpenDialog(w, { title: 'Pasta para guardar os saves', properties: ['openDirectory', 'createDirectory'] }) : null;
      if (!r || r.canceled) return status();
      path = r.filePaths[0];
    }
    db.setSetting('nuvemPasta', path);
    return status();
  });
  ipcMain.handle('cloud:driveLudusavi', () => tryRun(async () => { await deps.ensureRclone(); const name = drive.importExisting(LUDUSAVI_RCLONE_CONF); afterDriveConnected(); return `Google Drive conectado com o login do Ludusavi (${name})`; }));
  ipcMain.handle('cloud:driveLogin', () => tryRun(async () => { await deps.ensureRclone(); await drive.login(); afterDriveConnected(); return 'Google Drive conectado'; }));
  ipcMain.handle('deps:retry', async () => { try { await deps.ensureRclone(); } catch { /* o estado mostra o erro */ } return status(); });
  // Drive conectado num PC novo: traz sozinho os saves antigos do Ludusavi que estão no Drive
  function afterDriveConnected() {
    if (!db.getSetting('ludusaviImportado', false)) void ludusavi().catch(() => undefined);
    saves.retryPendingNow();
  }
  // na abertura: confere e baixa o que faltar, em segundo plano
  setTimeout(() => { void deps.ensureRclone().catch((e) => console.error('[dependências]', e)); }, 3000);
  deps.on('changed', () => saves.emit('deps'));
  ipcMain.handle('cloud:driveLogout', () => { drive.logout(); return status(); });
  ipcMain.handle('cloud:test', (_e, id: 'pasta' | 'gdrive') => tryRun(() => (id === 'pasta' ? folder : drive).test()));

  /**
   * Traz os backups antigos do Ludusavi como versões do launcher: lê a pasta local dele e, se ela não
   * existir neste PC, baixa a cópia que o Ludusavi mandou para o Google Drive.
   */
  // estado da importação do Ludusavi, para a tela mostrar o andamento e o resumo (inclusive da automática)
  let ludu: { running: boolean; progress: { index: number; total: number; game: string; step: string } | null; result: LudusaviImportResult | null; error: string | null } =
    { running: false, progress: null, result: null, error: null };
  let luduRun: Promise<LudusaviImportResult> | null = null;
  const luduChanged = () => saves.emit('ludusavi', ludu);

  const ludusavi = (): Promise<LudusaviImportResult> => {
    // uma importação por vez: um segundo clique acompanha a que já está rodando
    if (luduRun) return luduRun;
    ludu = { running: true, progress: null, result: null, error: null };
    luduChanged();
    let noDrive = false;
    luduRun = (async () => {
      let root = ludusaviBackupPath() ?? join(process.env.USERPROFILE ?? '', 'ludusavi-backup');
      let tmp: string | null = null;
      const empty = (note: string): LudusaviImportResult => ({ imported: [], already: 0, unmatched: [], uploadErrors: [], items: [], note });
      if (!existsSync(root)) {
        // PC sem Ludusavi: não é erro. Sem o Drive, tenta de novo quando ele for conectado.
        if (!drive.configured()) { noDrive = true; return empty('O Ludusavi não está neste PC. Conecte o Google Drive para buscar os backups dele por lá.'); }
        await deps.ensureRclone();
        ludu.progress = { index: 0, total: 0, game: '', step: 'baixando os backups do Ludusavi do Google Drive' };
        luduChanged();
        tmp = mkdtempSync(join(tmpdir(), 'niwgl-ludusavi-'));
        if (!(await drive.copyDown(ludusaviCloudPath(), tmp))) {
          rmSync(tmp, { recursive: true, force: true });
          return empty('Nenhum backup do Ludusavi neste PC nem no Google Drive: não há nada para trazer.');
        }
        root = tmp;
      }
      try {
        return await importLudusavi(db, saves, root, (p) => { ludu.progress = p; luduChanged(); });
      } finally {
        if (tmp) rmSync(tmp, { recursive: true, force: true });
      }
    })();
    luduRun.then((r) => { ludu = { running: false, progress: null, result: r, error: null }; if (!noDrive) db.setSetting('ludusaviImportado', true); })
      .catch((e) => { ludu = { running: false, progress: null, result: null, error: String(e?.message ?? e) }; console.error('[ludusavi]', e); })
      .finally(() => { luduRun = null; luduChanged(); });
    return luduRun;
  };
  ipcMain.handle('saves:ludusaviStatus', () => ludu);
  ipcMain.handle('saves:importLudusavi', async () => {
    try {
      const r = await ludusavi();
      if (r.note) return { ok: true, message: r.note };
      const extra = (r.already ? `, ${r.already} já estavam` : '') + (r.unmatched.length ? `; adicionados como não instalados: ${r.unmatched.join(', ')}` : '');
      return { ok: true, message: `Ludusavi: ${r.imported.length} jogos trazidos${extra}` };
    } catch (e: any) { return { ok: false, message: String(e?.message ?? e) }; }
  });
  // primeira vez: traz os saves do Ludusavi sozinho (depois de a biblioteca estar pronta)
  if (!db.getSetting('ludusaviImportado', false)) {
    setTimeout(() => {
      void ludusavi().then((r) => {
        if (r.imported.length) saves.emit('toast', `Saves antigos do Ludusavi trazidos para ${r.imported.length} jogos`);
      }).catch(() => undefined);
    }, 30_000);
  }

  // manifesto: atualiza em segundo plano (uma vez por semana)
  void manifest.refresh().catch((e) => console.error('[manifesto]', e));
  app.on('browser-window-focus', () => saves.retryPendingNow());

  return { saves, ask };
}
