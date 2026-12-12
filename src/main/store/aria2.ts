// Motor de torrent embutido: aria2c rodando escondido, controlado por JSON-RPC em 127.0.0.1.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';

export interface Aria2Status {
  gid: string;
  status: 'active' | 'waiting' | 'paused' | 'error' | 'complete' | 'removed';
  totalLength: string;
  completedLength: string;
  downloadSpeed: string;
  dir: string;
  errorMessage?: string;
  followedBy?: string[];
  bittorrent?: { info?: { name?: string } };
  files?: { path: string }[];
}

function freePort(): Promise<number> {
  return new Promise((ok, fail) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => ok(p));
    });
    s.on('error', fail);
  });
}

export class Aria2 {
  private child: ChildProcess | null = null;
  private port = 0;
  private secret = randomBytes(16).toString('hex');
  private starting: Promise<void> | null = null;
  private stopped = false;

  constructor(private exe: string, private sessionFile: string, private dir: () => string) {}

  available() { return existsSync(this.exe); }

  private async start() {
    this.port = await freePort();
    if (!existsSync(this.sessionFile)) writeFileSync(this.sessionFile, '');
    this.child = spawn(this.exe, [
      '--enable-rpc', `--rpc-listen-port=${this.port}`, '--rpc-listen-all=false', `--rpc-secret=${this.secret}`,
      `--dir=${this.dir()}`, '--continue=true', '--max-concurrent-downloads=2',
      `--input-file=${this.sessionFile}`, `--save-session=${this.sessionFile}`, '--save-session-interval=20',
      '--seed-time=0', '--bt-save-metadata=true', '--follow-torrent=mem', '--file-allocation=none',
      '--summary-interval=0', '--console-log-level=warn', '--auto-file-renaming=false',
    ], { windowsHide: true, stdio: 'ignore' });
    this.child.on('exit', () => { this.child = null; this.starting = null; });
    // espera o RPC responder
    for (let i = 0; i < 50; i++) {
      try { await this.rawCall('aria2.getVersion', []); return; } catch { await new Promise((ok) => setTimeout(ok, 200)); }
    }
    throw new Error('O motor de torrent não iniciou');
  }

  private ensure(): Promise<void> {
    if (this.stopped) return Promise.reject(new Error('Motor de torrent parado'));
    if (this.child && this.starting) return this.starting;
    this.starting = this.start().catch((e) => { this.starting = null; throw e; });
    return this.starting;
  }

  private async rawCall(method: string, params: unknown[]): Promise<any> {
    const r = await fetch(`http://127.0.0.1:${this.port}/jsonrpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params: [`token:${this.secret}`, ...params] }),
      signal: AbortSignal.timeout(10_000),
    });
    const j: any = await r.json();
    if (j.error) throw new Error(j.error.message);
    return j.result;
  }

  async call(method: string, ...params: unknown[]): Promise<any> {
    await this.ensure();
    return this.rawCall(method, params);
  }

  addUri(uri: string): Promise<string> { return this.call('aria2.addUri', [uri], { dir: this.dir() }); }
  status(gid: string): Promise<Aria2Status> {
    return this.call('aria2.tellStatus', gid, ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'dir', 'errorMessage', 'followedBy', 'bittorrent', 'files']);
  }
  pause(gid: string) { return this.call('aria2.forcePause', gid); }
  unpause(gid: string) { return this.call('aria2.unpause', gid); }
  async remove(gid: string) {
    try { await this.call('aria2.forceRemove', gid); } catch { /* já parado */ }
    try { await this.call('aria2.removeDownloadResult', gid); } catch { /* ignora */ }
  }

  isRunning() { return !!this.child; }

  async stop() {
    this.stopped = true;
    if (!this.child) return;
    try { await this.rawCall('aria2.saveSession', []); await this.rawCall('aria2.shutdown', []); } catch { this.child?.kill(); }
  }
}
