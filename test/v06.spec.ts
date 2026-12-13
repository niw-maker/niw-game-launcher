import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FolderRemote, parseRcloneConf, RcloneDriveRemote } from '../src/main/cloud/simpleRemotes';
import { isCompletedInPlaynite } from '../src/main/import/importers';
import { checkAccount } from '../src/main/store/debrid';

const TMP = join(__dirname, 'tmp', 'v06');
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('pasta do servidor', () => {
  it('envia, lista e baixa numa pasta comum', async () => {
    const root = join(TMP, 'servidor');
    const f = new FolderRemote(() => root);
    expect(await f.list('hades-1145360')).toEqual([]);
    mkdirSync(TMP, { recursive: true });
    const local = join(TMP, 'v1.zip');
    writeFileSync(local, 'save');
    await f.upload('hades-1145360', local, '20261213-010101_aaaaaaaa.zip');
    expect(await f.list('hades-1145360')).toEqual([{ name: '20261213-010101_aaaaaaaa.zip', size: 4 }]);
    await f.download('hades-1145360', '20261213-010101_aaaaaaaa.zip', join(TMP, 'baixado.zip'));
    expect(readFileSync(join(TMP, 'baixado.zip'), 'utf8')).toBe('save');
    expect(await f.test()).toMatch(/Funcionando/);
    expect(new FolderRemote(() => null).configured()).toBe(false);
  });
});

describe('Google Drive pelo rclone', () => {
  it('lê o rclone.conf e copia só o Drive', () => {
    const conf = parseRcloneConf('[ludusavi-1]\ntype = drive\nscope = drive\ntoken = {"access_token":"x","expiry":"2026"}\n\n[outro]\ntype = sftp\n');
    expect(conf.get('ludusavi-1')).toEqual({ type: 'drive', scope: 'drive', token: '{"access_token":"x","expiry":"2026"}' });
    mkdirSync(TMP, { recursive: true });
    const userConf = join(TMP, 'user.conf');
    writeFileSync(userConf, '[outro]\ntype = sftp\n\n[meudrive]\ntype = drive\ntoken = {"a":1}\n');
    const ours = join(TMP, 'nosso.conf');
    const d = new RcloneDriveRemote(() => process.execPath, ours);
    expect(d.importExisting(userConf)).toBe('meudrive');
    expect(d.configured()).toBe(true);
    expect(parseRcloneConf(readFileSync(ours, 'utf8')).get('niwgl-drive')?.token).toBe('{"a":1}');
    d.logout();
    expect(d.configured()).toBe(false);
  });
});

describe('zerados do Playnite', () => {
  it('status, categoria ou tag', () => {
    expect(isCompletedInPlaynite({ completionStatus: 'Played', tags: ['zerado'] })).toBe(true);
    expect(isCompletedInPlaynite({ completionStatus: 'Completed', tags: [] })).toBe(true);
    expect(isCompletedInPlaynite({ completionStatus: null, categories: ['Zerados'] })).toBe(true);
    expect(isCompletedInPlaynite({ completionStatus: 'Played', tags: ['Ação', 'zerado talvez'] })).toBe(false);
  });
});

describe('Real-Debrid e TorBox', () => {
  it('token inválido vira mensagem clara', async () => {
    const rd = await checkAccount('realdebrid', 'token-invalido-de-teste');
    expect(rd.ok).toBe(false);
    expect(rd.error).toMatch(/token inválido|HTTP/);
    const tb = await checkAccount('torbox', 'token-invalido-de-teste');
    expect(tb.ok).toBe(false);
  }, 30_000);
});
