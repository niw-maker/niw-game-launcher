// Loja de repacks (fontes do Hydra) e downloads: canais IPC.
import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import type { Db } from './db';
import { Downloader } from './store/downloader';
import { StoreSources } from './store/sources';

export function setupStore(db: Db, getWin: () => BrowserWindow | null, send: (type: 'downloads-changed' | 'store-changed' | 'toast', message?: string) => void) {
  const sources = new StoreSources(db);
  const dir = () => db.getSetting<string>('downloadsDir', join(app.getPath('downloads'), 'NiwGameLauncher'));
  const downloader = new Downloader(db, dir);

  let pendingEmit: NodeJS.Timeout | null = null;
  downloader.on('changed', () => {
    if (pendingEmit) return;
    pendingEmit = setTimeout(() => { pendingEmit = null; send('downloads-changed'); }, 500);
  });
  downloader.on('done', (id: number) => {
    const d = downloader.list().find((x) => x.id === id);
    if (d) send('toast', `Download concluído: ${d.title}`);
  });

  ipcMain.handle('store:sources', () => sources.list());
  ipcMain.handle('store:addSource', async (_e, url: string) => {
    const id = sources.add(url);
    await sources.refresh(id);
    return sources.list();
  });
  ipcMain.handle('store:removeSource', (_e, id: number) => { sources.remove(id); return sources.list(); });
  ipcMain.handle('store:toggleSource', (_e, id: number, enabled: boolean) => { sources.setEnabled(id, enabled); return sources.list(); });
  ipcMain.handle('store:importHydra', async () => {
    const imported = sources.importFromHydra();
    await sources.refreshAll(() => send('store-changed'));
    return { imported, sources: sources.list() };
  });
  ipcMain.handle('store:refresh', async () => { await sources.refreshAll(() => send('store-changed')); return sources.list(); });
  ipcMain.handle('store:search', (_e, q: string) => sources.search(q));
  ipcMain.handle('store:download', async (_e, optionId: number) => {
    const item = sources.itemById(optionId);
    if (!item) return { ok: false, message: 'Item não encontrado' };
    const r = await downloader.add(item.title, item.source, item.uris);
    if (r.id) return { ok: true, message: 'Adicionado aos downloads' };
    if (r.external) {
      await shell.openExternal(r.external.url);
      return { ok: true, external: true, message: `Abrindo fora do launcher: ${r.external.reason}` };
    }
    return { ok: false, message: 'Nenhum link funcionou' };
  });
  ipcMain.handle('downloads:list', () => downloader.list());
  ipcMain.handle('downloads:action', async (_e, id: number, action: string) => {
    switch (action) {
      case 'pausar': downloader.pause(id); return { ok: true };
      case 'continuar': downloader.resume(id); return { ok: true };
      case 'remover': downloader.remove(id, false); return { ok: true };
      case 'apagar': downloader.remove(id, true); return { ok: true };
      case 'instalar': return downloader.install(id);
      case 'pasta': {
        const d = downloader.list().find((x) => x.id === id);
        if (d?.extractedDir) void shell.openPath(d.extractedDir);
        else if (d?.file) shell.showItemInFolder(d.file);
        return { ok: true };
      }
    }
    return { ok: false, message: 'Ação desconhecida' };
  });
  ipcMain.handle('downloads:dir', () => dir());
  ipcMain.handle('downloads:setDir', async () => {
    const w = getWin();
    const r = w ? await dialog.showOpenDialog(w, { properties: ['openDirectory', 'createDirectory'], title: 'Pasta dos downloads' }) : null;
    if (r && !r.canceled) db.setSetting('downloadsDir', r.filePaths[0]);
    return dir();
  });

  downloader.pump();
  // fontes: atualiza uma vez por dia em segundo plano
  const last = Math.max(0, ...sources.list().map((s) => s.lastFetch ?? 0));
  if (sources.list().length && Date.now() - last > 24 * 3600_000) void sources.refreshAll(() => send('store-changed'));

  return { downloader, sources };
}
