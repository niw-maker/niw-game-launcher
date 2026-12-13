// Teste opcional do download automático do rclone (rede de verdade). Só roda com NIWGL_DEPS=1.
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Deps } from '../src/main/deps';

const TMP = join(__dirname, 'tmp', 'deps');

describe.skipIf(!process.env.NIWGL_DEPS)('dependências (rede real)', () => {
  it('num PC sem rclone, baixa o oficial, confere o hash e deixa pronto', async () => {
    rmSync(TMP, { recursive: true, force: true });
    const deps = new Deps(join(TMP, 'bin'), () => []); // "outro PC": nenhum rclone por perto
    expect(deps.findRclone()).toBeNull();
    const estados: string[] = [];
    deps.on('changed', (s) => estados.push(s.rclone.state));
    const p = await deps.ensureRclone();
    expect(p).toBe(join(TMP, 'bin', 'rclone.exe'));
    expect(existsSync(p)).toBe(true);
    expect(deps.status.rclone.state).toBe('pronto');
    expect(deps.status.rclone.version).toMatch(/^v\d+\.\d+/);
    expect(estados).toContain('baixando');
    // segunda vez: usa o que já baixou, sem baixar de novo
    expect(await deps.ensureRclone()).toBe(p);
    console.log('rclone baixado:', deps.status.rclone.version);
    rmSync(TMP, { recursive: true, force: true });
  }, 180_000);
});
