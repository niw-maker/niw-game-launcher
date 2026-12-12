// Teste opcional contra o servidor de verdade: só roda com NIWGL_SFTP_KEY definido.
// Usa uma pasta de teste no servidor e a apaga no fim.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import SftpClient from 'ssh2-sftp-client';
import { SftpRemote } from '../src/main/cloud/remotes';

const KEY = process.env.NIWGL_SFTP_KEY;
const TMP = join(__dirname, 'tmp', 'sftp');

describe.skipIf(!KEY)('SFTP no niwzinn (real)', () => {
  it('envia, lista e baixa um pacote', async () => {
    const cfg = { host: 'niwzinn.local', port: 22, user: 'niw', baseDir: 'niw-launcher-saves-teste', keyFile: KEY! };
    const remote = new SftpRemote(() => cfg);
    expect(await remote.test()).toMatch(/Conectado/);
    mkdirSync(TMP, { recursive: true });
    const local = join(TMP, '20261212-040000_abcdef12.zip');
    writeFileSync(local, Buffer.alloc(300_000, 7));
    await remote.upload('jogo-teste-1', local, '20261212-040000_abcdef12.zip');
    const list = await remote.list('jogo-teste-1');
    expect(list).toEqual([{ name: '20261212-040000_abcdef12.zip', size: 300_000 }]);
    await remote.download('jogo-teste-1', '20261212-040000_abcdef12.zip', join(TMP, 'baixado.zip'));
    expect(readFileSync(join(TMP, 'baixado.zip')).equals(readFileSync(local))).toBe(true);
    // limpeza no servidor
    const c = new SftpClient();
    await c.connect({ host: cfg.host, username: cfg.user, privateKey: readFileSync(KEY!) });
    await c.rmdir(`${await c.cwd()}/niw-launcher-saves-teste`, true);
    await c.end();
    rmSync(TMP, { recursive: true, force: true });
  });
});
