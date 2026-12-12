// Ponte segura entre a interface e o processo principal.
import { contextBridge, ipcRenderer } from 'electron';
import type { Api, LauncherEvent } from '../shared/types';

const api: Api = {
  listGames: () => ipcRenderer.invoke('games:list'),
  getGame: (id) => ipcRenderer.invoke('games:get', id),
  updateGame: (id, patch) => ipcRenderer.invoke('games:update', id, patch),
  removeGame: (id) => ipcRenderer.invoke('games:remove', id),
  addGameManual: (p) => ipcRenderer.invoke('games:addManual', p),
  pickExe: () => ipcRenderer.invoke('dialog:exe'),
  pickFolder: () => ipcRenderer.invoke('dialog:folder'),
  launchGame: (id, opts) => ipcRenderer.invoke('games:launch', id, opts ?? {}),
  setGameAccount: (id, steamId) => ipcRenderer.invoke('games:setAccount', id, steamId),
  steamStatus: () => ipcRenderer.invoke('steam:status'),
  setMainSteamAccount: (id) => ipcRenderer.invoke('steam:setMain', id),
  prepareOwnSteam: () => ipcRenderer.invoke('steam:prepare'),
  openSteamLogin: () => ipcRenderer.invoke('steam:login'),
  removeSteamAccount: (id) => ipcRenderer.invoke('steam:remove', id),
  openFolder: (id) => ipcRenderer.invoke('games:openFolder', id),
  sessions: (id) => ipcRenderer.invoke('games:sessions', id),
  daily: (id, days) => ipcRenderer.invoke('games:daily', id, days),
  searchMetadata: (term) => ipcRenderer.invoke('meta:search', term),
  applyMetadata: (id, appId) => ipcRenderer.invoke('meta:apply', id, appId),
  refreshMissingMetadata: () => ipcRenderer.invoke('meta:refresh'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  rescan: () => ipcRenderer.invoke('library:rescan'),
  importPlaynite: () => ipcRenderer.invoke('import:playnite'),
  importSteamPlaytime: () => ipcRenderer.invoke('import:steam'),
  saveInfo: (id, withRemote) => ipcRenderer.invoke('saves:info', id, withRemote ?? true),
  backupNow: (id) => ipcRenderer.invoke('saves:backup', id),
  restoreSave: (id, name) => ipcRenderer.invoke('saves:restore', id, name),
  addSavePath: (id) => ipcRenderer.invoke('saves:addPath', id),
  removeSavePath: (id, p) => ipcRenderer.invoke('saves:removePath', id, p),
  cloudStatus: () => ipcRenderer.invoke('cloud:status'),
  setCloud: (patch) => ipcRenderer.invoke('cloud:set', patch),
  connectDrive: () => ipcRenderer.invoke('cloud:connectDrive'),
  disconnectDrive: () => ipcRenderer.invoke('cloud:disconnectDrive'),
  testRemote: (id) => ipcRenderer.invoke('cloud:test', id),
  backupAll: () => ipcRenderer.invoke('saves:backupAll'),
  storeSources: () => ipcRenderer.invoke('store:sources'),
  storeAddSource: (url) => ipcRenderer.invoke('store:addSource', url),
  storeRemoveSource: (id) => ipcRenderer.invoke('store:removeSource', id),
  storeToggleSource: (id, enabled) => ipcRenderer.invoke('store:toggleSource', id, enabled),
  storeImportHydra: () => ipcRenderer.invoke('store:importHydra'),
  storeRefresh: () => ipcRenderer.invoke('store:refresh'),
  storeSearch: (q) => ipcRenderer.invoke('store:search', q),
  storeOptions: (appId) => ipcRenderer.invoke('store:options', appId),
  storeDownload: (o) => ipcRenderer.invoke('store:download', o),
  downloads: () => ipcRenderer.invoke('downloads:list'),
  downloadAction: (id, action) => ipcRenderer.invoke('downloads:action', id, action),
  downloadsDir: () => ipcRenderer.invoke('downloads:dir'),
  setDownloadsDir: () => ipcRenderer.invoke('downloads:setDir'),
  onEvent: (cb) => {
    const fn = (_e: unknown, ev: LauncherEvent) => cb(ev);
    ipcRenderer.on('launcher:event', fn);
    return () => ipcRenderer.removeListener('launcher:event', fn);
  },
};

contextBridge.exposeInMainWorld('api', api);
