// A pasta de download da loja é sempre uma das pastas que detectam repacks.
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => 'C:\\Users\\Teste\\Downloads', isPackaged: false, getAppPath: () => '.' },
  dialog: {}, ipcMain: { handle: vi.fn() }, safeStorage: {}, shell: {},
}));

describe('pasta de download', () => {
  it('ignora escolha antiga fora das pastas vigiadas e segue a escolha dentro delas', async () => {
    const { Db } = await import('../src/main/db');
    const { setupStore } = await import('../src/main/storeIpc');
    const { ipcMain } = await import('electron');
    const db = new Db(':memory:');
    db.setSetting('watchedFolders', ['D:\\Jogos', 'E:\\Repacks']);
    db.setSetting('downloadsDir', 'C:\\Users\\Teste\\Downloads\\NiwGameLauncher'); // escolha antiga (v0.4)
    const api = setupStore(db, () => null, () => undefined, () => undefined);
    const handlers = new Map((ipcMain.handle as any).mock.calls.map((c: any[]) => [c[0], c[1]]));
    const choices = () => (handlers.get('downloads:dirChoices') as any)();
    expect(choices().current).toBe('D:\\Jogos');
    (handlers.get('downloads:setDirTo') as any)(null, 'e:\\repacks');
    expect(choices().current).toBe('E:\\Repacks');
    db.setSetting('watchedFolders', ['D:\\Jogos']); // a pasta escolhida deixou de ser vigiada
    expect(choices().current).toBe('D:\\Jogos');
    void api.downloader.stopAll();
  });
});
