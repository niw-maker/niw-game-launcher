// Loja de repacks (fontes do Hydra) e downloads: canais IPC.
import { confereEspaco, espacoLivre } from './store/espaco';
import { abrirNavegador } from './store/navegador';
import { existsSync } from 'node:fs';
import { app, dialog, ipcMain, safeStorage, shell, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import type { Db } from './db';
import { Downloader } from './store/downloader';
import { Aria2 } from './store/aria2';
import { StoreSources } from './store/sources';
import { searchSteamStore } from './metadata/steamStore';
import { normalizeName } from './library/names';
import { loadStoreHome } from './store/home';
import { checkAccount, type DebridId } from './store/debrid';
import type { StoreGroup, StoreOption } from '@shared/types';

export function setupStore(db: Db, getWin: () => BrowserWindow | null, send: (type: 'downloads-changed' | 'store-changed' | 'toast', message?: string) => void, addWatchedFolder: (p: string) => void) {
  const sources = new StoreSources(db);
  // a loja baixa direto numa pasta vigiada da biblioteca, para o jogo aparecer sozinho depois de baixado/instalado
  // (NIWGL_DOWNLOADS: pasta alternativa nos testes)
  const watched = () => db.getSetting<string[]>('watchedFolders', []);
  // a pasta de download é sempre uma das pastas que detectam repacks: uma escolha antiga fora delas é ignorada
  const dir = () => {
    if (process.env.NIWGL_DOWNLOADS) return process.env.NIWGL_DOWNLOADS;
    const w = watched();
    const chosen = db.getSetting<string | null>('downloadsDir', null);
    return w.find((x) => chosen && x.toLowerCase() === chosen.toLowerCase()) ?? w[0] ?? join(app.getPath('downloads'), 'NiwGameLauncher');
  };
  const aria2Exe = app.isPackaged ? join(process.resourcesPath, 'bin', 'aria2c.exe') : join(app.getAppPath(), 'resources', 'bin', 'aria2c.exe');
  const aria2 = new Aria2(aria2Exe, join(app.getPath('userData'), 'torrents.session'), dir);
  // tokens do Real-Debrid/TorBox guardados criptografados pelo Windows (safeStorage)
  const debridToken = (s: DebridId): string | null => {
    const enc = db.getSetting<string | null>(`debrid.${s}`, null);
    if (!enc) return null;
    try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; }
  };
  const debridInfo = async (s: DebridId) => {
    const t = debridToken(s);
    if (!t) return { configured: false, ok: false };
    return { configured: true, ...(await checkAccount(s, t)) };
  };
  const downloader = new Downloader(db, dir, aria2, debridToken);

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
    if (!existsSync(join(process.env.APPDATA ?? '', 'hydralauncher', 'hydra-db'))) {
      return { imported: 0, sources: sources.list(), message: 'O Hydra não está instalado neste PC. Adicione as fontes pelo link na aba Fontes (cole o endereço .json da fonte).' };
    }
    const imported = sources.importFromHydra();
    await sources.refreshAll(() => send('store-changed'));
    return { imported, sources: sources.list() };
  });
  ipcMain.handle('store:refresh', async () => { await sources.refreshAll(() => send('store-changed')); return sources.list(); });
  // busca: jogos da Steam (as fontes do Hydra respondem por appid) + itens das fontes baixadas inteiras
  ipcMain.handle('store:search', async (_e, q: string) => {
    const local = sources.search(q);
    let steamGroups: StoreGroup[] = [];
    if (sources.hydraIds().length) {
      try {
        steamGroups = (await searchSteamStore(q)).map((r) => ({ key: normalizeName(r.name), name: r.name, options: [], appId: r.appId, image: r.image }));
      } catch { /* sem internet: fica só o índice local */ }
    }
    const out = [...steamGroups];
    for (const g of local) {
      const same = out.find((x) => x.key === g.key);
      if (same) same.options.push(...g.options); else out.push(g);
    }
    return out;
  });
  ipcMain.handle('store:home', async () => { try { return await loadStoreHome(sources.hydraApi()); } catch { return []; } });
  ipcMain.handle('downloads:dirChoices', () => ({ current: dir(), folders: watched() }));
  ipcMain.handle('downloads:setDirTo', (_e, p: string) => { db.setSetting('downloadsDir', p); return dir(); });
  ipcMain.handle('store:options', async (_e, appId: number) => {
    try { return { options: await sources.hydraOptions(appId) }; } catch (e: any) { return { options: [], error: String(e?.message ?? e) }; }
  });
  ipcMain.handle('debrid:status', async () => ({ realdebrid: await debridInfo('realdebrid'), torbox: await debridInfo('torbox') }));
  ipcMain.handle('debrid:setToken', async (_e, s: DebridId, token: string | null) => {
    if (!token) { db.setSetting(`debrid.${s}`, null); return { configured: false, ok: false }; }
    const acc = await checkAccount(s, token.trim());
    if (acc.ok) db.setSetting(`debrid.${s}`, safeStorage.encryptString(token.trim()).toString('base64'));
    return { configured: acc.ok, ...acc };
  });
  ipcMain.handle('store:download', async (_e, item: Pick<StoreOption, 'title' | 'source' | 'uris'> & { sizeBytes?: number | null }, via: 'direto' | DebridId = 'direto') => {
    if (!item?.uris?.length) return { ok: false, message: 'Esta opção não tem links' };
    const espaco = confereEspaco(item.sizeBytes, espacoLivre(downloader.pasta()));
    if (!espaco.ok) return { ok: false, message: espaco.aviso };
    const extra = espaco.aviso ? ` ${espaco.aviso}` : '';
    if (via !== 'direto') {
      try { downloader.addDebrid(item.title, item.source, item.uris, via); return { ok: true, message: `Enviado para o ${via === 'realdebrid' ? 'Real-Debrid' : 'TorBox'}.${extra}` }; } catch (e: any) { return { ok: false, message: String(e?.message ?? e) }; }
    }
    const r = await downloader.add(item.title, item.source, item.uris);
    if (r.id) return { ok: true, message: `Adicionado aos downloads.${extra}` };
    if (r.external) {
      // magnet sem o motor de torrent: só o programa de torrent do Windows abre
      if (/^magnet:/i.test(r.external.url)) {
        await shell.openExternal(r.external.url);
        return { ok: true, external: true, message: `Abrindo fora do launcher: ${r.external.reason}` };
      }
      // sites que só baixam pelo navegador (gofile…): abre dentro do launcher e o download vem para a aba Downloads
      abrirNavegador(r.external.url, item.title, item.source, downloader, getWin(), { toast: (m) => send('toast', m), downloadsMudou: () => send('downloads-changed') });
      return { ok: true, external: true, message: 'Abri o site numa janela do launcher: clique em Download lá e o download aparece na aba Downloads' };
    }
    return { ok: false, message: 'Nenhum link funcionou' };
  });
  ipcMain.handle('downloads:list', () => downloader.list());
  ipcMain.handle('downloads:action', async (_e, id: number, action: string) => {
    switch (action) {
      case 'pausar': downloader.pause(id); return { ok: true };
      case 'continuar': downloader.resume(id); return { ok: true };
      case 'remover': await downloader.remove(id, false); return { ok: true };
      case 'apagar':
        try { await downloader.remove(id, true); return { ok: true }; } catch (e: any) { return { ok: false, message: `Não consegui apagar tudo: ${e?.message ?? e}` }; }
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
    // outra pasta: ela também passa a detectar repacks, para o jogo baixado aparecer na biblioteca
    if (r && !r.canceled) { addWatchedFolder(r.filePaths[0]); db.setSetting('downloadsDir', r.filePaths[0]); }
    return dir();
  });

  downloader.pump();
  // fontes importadas pela v0.4.0 (sem o id do Hydra): importa de novo para passar a usar a API do Hydra
  if (sources.list().some((s) => !s.viaHydra) && sources.list().length) {
    try { sources.importFromHydra(); void sources.refreshAll(() => send('store-changed')); } catch { /* sem Hydra instalado */ }
  }
  // fontes: atualiza uma vez por dia em segundo plano
  const last = Math.max(0, ...sources.list().map((s) => s.lastFetch ?? 0));
  if (sources.list().length && Date.now() - last > 24 * 3600_000) void sources.refreshAll(() => send('store-changed'));

  return { downloader, sources };
}
