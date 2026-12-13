// Dependências baixadas sozinhas quando faltam no PC (ex.: outro computador sem o launcher antigo).
// Hoje: o rclone, usado para o Google Drive. Vem da release oficial no GitHub e é conferido pelo
// SHA256SUMS oficial antes de ser usado. Fica em %APPDATA%\NiwGameLauncher\bin.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import yauzl from 'yauzl';
import type { DepStatus } from '@shared/types';

const run = promisify(execFile);
const UA = { 'User-Agent': 'NiwGameLauncher' };

function extractEntry(zip: Buffer, endsWith: string): Promise<Buffer> {
  return new Promise((ok, fail) => yauzl.fromBuffer(zip, { lazyEntries: true }, (err, z) => {
    if (err || !z) return fail(err);
    let found = false;
    z.on('entry', (e: yauzl.Entry) => {
      if (!e.fileName.toLowerCase().endsWith(endsWith)) return z.readEntry();
      found = true;
      z.openReadStream(e, (e2, s) => {
        if (e2 || !s) return fail(e2);
        const parts: Buffer[] = [];
        s.on('data', (d: Buffer) => parts.push(d)).on('end', () => ok(Buffer.concat(parts))).on('error', fail);
      });
    });
    z.on('end', () => { if (!found) fail(new Error(`${endsWith} não está no pacote`)); });
    z.readEntry();
  }));
}

export class Deps extends EventEmitter {
  private rcloneJob: Promise<string> | null = null;
  status: DepStatus = { rclone: { state: 'verificando', path: null, version: null, error: null } };

  constructor(private binDir: string, private candidates: () => string[]) { super(); }

  private set(patch: Partial<DepStatus['rclone']>) {
    this.status = { rclone: { ...this.status.rclone, ...patch } };
    this.emit('changed', this.status);
  }

  /** Caminho do rclone já disponível neste PC (o baixado pelo launcher vem primeiro). */
  findRclone(): string | null {
    for (const c of [join(this.binDir, 'rclone.exe'), ...this.candidates()]) if (c && existsSync(c)) return c;
    return null;
  }

  /** Garante o rclone: usa o que existir ou baixa a versão oficial. */
  ensureRclone(): Promise<string> {
    const have = this.findRclone();
    if (have) {
      if (this.status.rclone.state !== 'pronto') void this.markReady(have);
      return Promise.resolve(have);
    }
    if (this.rcloneJob) return this.rcloneJob;
    this.rcloneJob = this.downloadRclone()
      .then(async (p) => { await this.markReady(p); return p; })
      .catch((e) => { this.set({ state: 'erro', error: String(e?.message ?? e) }); throw e; })
      .finally(() => { this.rcloneJob = null; });
    return this.rcloneJob;
  }

  private async markReady(path: string) {
    let version: string | null = null;
    try { version = (await run(path, ['version'], { windowsHide: true, timeout: 20_000 })).stdout.split('\n')[0].replace(/^rclone\s+/, '').trim(); } catch { /* ignora */ }
    this.set({ state: 'pronto', path, version, error: null });
  }

  private async downloadRclone(): Promise<string> {
    this.set({ state: 'baixando', error: null, progress: 0 });
    const rel = await (await fetch('https://api.github.com/repos/rclone/rclone/releases/latest', { headers: { ...UA, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(30_000) })).json() as any;
    const asset = (rel.assets ?? []).find((a: any) => /windows-amd64\.zip$/.test(a.name));
    const sums = (rel.assets ?? []).find((a: any) => a.name === 'SHA256SUMS');
    if (!asset || !sums) throw new Error('não achei o rclone para Windows na release oficial');
    const r = await fetch(asset.browser_download_url, { headers: UA });
    if (!r.ok || !r.body) throw new Error(`download do rclone falhou (HTTP ${r.status})`);
    const total = Number(r.headers.get('content-length') ?? asset.size ?? 0);
    const parts: Uint8Array[] = [];
    let done = 0;
    const reader = r.body.getReader();
    for (;;) {
      const { value, done: end } = await reader.read();
      if (end) break;
      parts.push(value);
      done += value.length;
      if (total) this.set({ progress: Math.round((done / total) * 100) });
    }
    const zip = Buffer.concat(parts);
    // confere com o SHA256SUMS oficial do rclone
    const sumsText = await (await fetch(sums.browser_download_url, { headers: UA })).text();
    const expected = sumsText.split('\n').find((l) => l.trim().endsWith(asset.name))?.split(/\s+/)[0];
    const got = createHash('sha256').update(zip).digest('hex');
    if (!expected || expected !== got) throw new Error('o arquivo do rclone não confere com o hash oficial; não foi usado');
    const exe = await extractEntry(zip, '/rclone.exe');
    mkdirSync(this.binDir, { recursive: true });
    const dest = join(this.binDir, 'rclone.exe');
    writeFileSync(dest + '.part', exe);
    rmSync(dest, { force: true });
    renameSync(dest + '.part', dest);
    return dest;
  }
}
