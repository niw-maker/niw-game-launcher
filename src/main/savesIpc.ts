// Saves e nuvem: monta o motor, os destinos e os canais IPC.
import { app, dialog, ipcMain, safeStorage, shell, type BrowserWindow } from 'electron';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CloudStatus } from '@shared/types';
import type { Db } from './db';
import { DriveRemote, ensureSshKey, SftpRemote } from './cloud/remotes';
import { SaveService, type ConflictChoice } from './saves/engine';
import { ManifestStore } from './saves/manifest';

export interface CloudSettings {
  sftpHost: string;
  sftpPort: number;
  sftpUser: string;
  sftpDir: string;
  sftpEnabled: boolean;
  googleClientId: string;
  googleClientSecret: string;
}

const CLOUD_DEFAULTS: CloudSettings = {
  sftpHost: 'niwzinn.local',
  sftpPort: 22,
  sftpUser: 'niw',
  sftpDir: 'niw-launcher-saves',
  sftpEnabled: true,
  googleClientId: '',
  googleClientSecret: '',
};

export function setupSaves(db: Db, dataDir: string, storeRoots: () => string[], getWin: () => BrowserWindow | null) {
  const cloud = (): CloudSettings => ({ ...CLOUD_DEFAULTS, ...db.getSetting<Partial<CloudSettings>>('nuvem', {}) });
  const keyFile = join(dataDir, 'ssh', 'id_ed25519');
  const tokenFile = join(dataDir, 'google-token.bin');

  const sftp = new SftpRemote(() => {
    const c = cloud();
    return c.sftpEnabled ? { host: c.sftpHost, port: c.sftpPort, user: c.sftpUser, baseDir: c.sftpDir, keyFile } : null;
  });
  const drive = new DriveRemote(
    () => {
      const c = cloud();
      const secret = c.googleClientSecret && safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(Buffer.from(c.googleClientSecret, 'base64')) : '';
      return c.googleClientId ? { clientId: c.googleClientId, clientSecret: secret } : null;
    },
    () => {
      if (!existsSync(tokenFile)) return null;
      try { return JSON.parse(safeStorage.decryptString(readFileSync(tokenFile))); } catch { return null; }
    },
    (t) => {
      if (!t) { rmSync(tokenFile, { force: true }); return; }
      writeFileSync(tokenFile, safeStorage.encryptString(JSON.stringify(t)));
    },
  );

  const manifest = new ManifestStore(join(dataDir, 'manifesto-saves.json'));
  const saves = new SaveService(db, manifest, join(dataDir, 'saves'), [sftp, drive], storeRoots);

  const status = (): CloudStatus => {
    const c = cloud();
    return {
      sftp: { host: c.sftpHost, port: c.sftpPort, user: c.sftpUser, dir: c.sftpDir, enabled: c.sftpEnabled, publicKey: ensureSshKey(keyFile), configured: sftp.configured() },
      drive: { clientId: c.googleClientId, hasSecret: !!c.googleClientSecret, connected: drive.configured() },
    };
  };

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
  ipcMain.handle('cloud:set', (_e, patch: Partial<CloudSettings>) => {
    const cur = db.getSetting<Partial<CloudSettings>>('nuvem', {});
    const next = { ...cur, ...patch };
    if (patch.googleClientSecret !== undefined) {
      next.googleClientSecret = patch.googleClientSecret && safeStorage.isEncryptionAvailable()
        ? safeStorage.encryptString(patch.googleClientSecret).toString('base64') : '';
    }
    db.setSetting('nuvem', next);
    return status();
  });
  ipcMain.handle('cloud:connectDrive', async () => {
    try {
      await drive.authorize((url) => void shell.openExternal(url));
      return { ok: true };
    } catch (e: any) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  });
  ipcMain.handle('cloud:disconnectDrive', () => { drive.disconnect(); return status(); });
  ipcMain.handle('cloud:test', async (_e, id: 'niwzinn' | 'gdrive') => {
    try {
      return { ok: true, message: await (id === 'niwzinn' ? sftp : drive).test() };
    } catch (e: any) {
      return { ok: false, message: String(e?.message ?? e) };
    }
  });

  // manifesto: atualiza em segundo plano (uma vez por semana)
  void manifest.refresh().catch((e) => console.error('[manifesto]', e));
  ensureSshKey(keyFile);
  app.on('browser-window-focus', () => saves.retryPendingNow());

  return { saves, ask };
}
