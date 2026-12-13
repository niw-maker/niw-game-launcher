// Teste opcional contra o Google Drive de verdade (login do Ludusavi copiado para uma configuração de teste).
// Só roda com NIWGL_DRIVE=1. Usa a pasta de teste NiwGameLauncher/saves/_teste e a apaga no fim.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DRIVE_REMOTE, RcloneDriveRemote } from '../src/main/cloud/simpleRemotes';

const RCLONE = 'C:\\Users\\Lucas\\Documents\\meu launcher jogos\\rclone\\rclone.exe';
const USER_CONF = join(process.env.APPDATA ?? '', 'rclone', 'rclone.conf');
const TMP = join(__dirname, 'tmp', 'drive');

describe.skipIf(!process.env.NIWGL_DRIVE || !existsSync(RCLONE) || !existsSync(USER_CONF))('Google Drive real (rclone)', () => {
  it('conecta com o login do Ludusavi, envia, lista e baixa', async () => {
    rmSync(TMP, { recursive: true, force: true });
    mkdirSync(TMP, { recursive: true });
    const before = readFileSync(USER_CONF, 'utf8');
    const conf = join(TMP, 'rclone.conf');
    const drive = new RcloneDriveRemote(() => RCLONE, conf);
    expect(drive.configured()).toBe(false);
    drive.importExisting(USER_CONF);
    expect(drive.configured()).toBe(true);
    expect(readFileSync(USER_CONF, 'utf8')).toBe(before); // o do Ludusavi não muda
    expect(await drive.test()).toMatch(/Funcionando/);
    const f = join(TMP, '20261213-000000_abcdef12.zip');
    writeFileSync(f, Buffer.alloc(50_000, 3));
    await drive.upload('_teste', f, '20261213-000000_abcdef12.zip');
    expect(await drive.list('_teste')).toEqual([{ name: '20261213-000000_abcdef12.zip', size: 50_000 }]);
    await drive.download('_teste', '20261213-000000_abcdef12.zip', join(TMP, 'baixado.zip'));
    expect(readFileSync(join(TMP, 'baixado.zip')).equals(readFileSync(f))).toBe(true);
    expect(await drive.list('pasta-que-nao-existe')).toEqual([]);
    execFileSync(RCLONE, ['purge', `${DRIVE_REMOTE}:NiwGameLauncher/saves/_teste`, '--config', conf], { windowsHide: true });
    rmSync(TMP, { recursive: true, force: true });
  }, 180_000);
});
