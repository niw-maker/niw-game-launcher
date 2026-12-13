// Destinos simples dos saves:
// - FolderRemote: qualquer pasta, inclusive de rede (\\niwzinn.local\AppData\...), como no Explorador do Windows;
// - RcloneDriveRemote: Google Drive pelo rclone, que já tem o login do Google pronto (o mesmo que o Ludusavi usa).
import { execFile, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { Remote, RemoteFile } from './remotes';

const run = promisify(execFile);

export class FolderRemote implements Remote {
  readonly id = 'pasta';
  readonly label = 'Pasta do servidor';

  constructor(private root: () => string | null) {}

  configured() { return !!this.root(); }

  private dir(gameDir: string) { return join(this.root()!, gameDir); }

  async list(gameDir: string): Promise<RemoteFile[]> {
    const d = this.dir(gameDir);
    if (!existsSync(d)) return [];
    return readdirSync(d).filter((f) => f.endsWith('.zip')).map((name) => ({ name, size: statSync(join(d, name)).size }));
  }

  async upload(gameDir: string, localFile: string, name: string) {
    const d = this.dir(gameDir);
    mkdirSync(d, { recursive: true });
    copyFileSync(localFile, join(d, name + '.part'));
    renameSync(join(d, name + '.part'), join(d, name));
  }

  async download(gameDir: string, name: string, dest: string) {
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(join(this.dir(gameDir), name), dest);
  }

  async test(): Promise<string> {
    const root = this.root();
    if (!root) throw new Error('nenhuma pasta escolhida');
    mkdirSync(root, { recursive: true });
    const probe = join(root, `.teste-${Date.now()}`);
    writeFileSync(probe, 'ok');
    const { rmSync } = await import('node:fs');
    rmSync(probe, { force: true });
    return `Funcionando: ${root}`;
  }
}

/** Procura um rclone.exe: o embutido, o da pasta do launcher antigo do Lucas ou o do PATH. */
export function findRclone(candidates: string[]): string | null {
  for (const c of candidates) if (c && existsSync(c)) return c;
  return null;
}

/** Seção [nome] de um rclone.conf como mapa. */
export function parseRcloneConf(text: string): Map<string, Record<string, string>> {
  const out = new Map<string, Record<string, string>>();
  let cur: Record<string, string> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const sec = line.match(/^\[(.+)\]$/);
    if (sec) { cur = {}; out.set(sec[1], cur); continue; }
    const kv = line.match(/^([^=#;]+?)\s*=\s*(.*)$/);
    if (kv && cur) cur[kv[1]] = kv[2];
  }
  return out;
}

export const DRIVE_REMOTE = 'niwgl-drive';
const DRIVE_DIR = 'NiwGameLauncher/saves';

export class RcloneDriveRemote implements Remote {
  readonly id = 'gdrive';
  readonly label = 'Google Drive';

  constructor(private exe: () => string | null, private conf: string) {}

  configured() {
    if (!this.exe() || !existsSync(this.conf)) return false;
    return parseRcloneConf(readFileSync(this.conf, 'utf8')).get(DRIVE_REMOTE)?.token != null;
  }

  private async rc(args: string[], timeout = 120_000): Promise<string> {
    const exe = this.exe();
    if (!exe) throw new Error('rclone não encontrado');
    const { stdout } = await run(exe, [...args, '--config', this.conf], { windowsHide: true, timeout, maxBuffer: 20 * 1024 * 1024 });
    return stdout;
  }

  private path(gameDir: string, name = '') { return `${DRIVE_REMOTE}:${DRIVE_DIR}/${gameDir}${name ? '/' + name : ''}`; }

  async list(gameDir: string): Promise<RemoteFile[]> {
    try {
      const out = await this.rc(['lsjson', this.path(gameDir), '--files-only']);
      return (JSON.parse(out) as { Name: string; Size: number }[]).filter((f) => f.Name.endsWith('.zip')).map((f) => ({ name: f.Name, size: f.Size }));
    } catch (e: any) {
      if (/directory not found|not found/i.test(String(e?.stderr ?? e?.message))) return [];
      throw new Error(`Google Drive: ${String(e?.stderr ?? e?.message ?? e).split('\n').filter(Boolean).pop()}`);
    }
  }

  async upload(gameDir: string, localFile: string, name: string) {
    await this.rc(['copyto', localFile, this.path(gameDir, name)], 30 * 60_000);
  }

  async download(gameDir: string, name: string, dest: string) {
    mkdirSync(dirname(dest), { recursive: true });
    await this.rc(['copyto', this.path(gameDir, name), dest], 30 * 60_000);
  }

  async test(): Promise<string> {
    await this.rc(['mkdir', `${DRIVE_REMOTE}:${DRIVE_DIR}`]);
    return 'Funcionando: pasta NiwGameLauncher/saves no seu Google Drive';
  }

  private writeSection(values: Record<string, string>) {
    const all = existsSync(this.conf) ? parseRcloneConf(readFileSync(this.conf, 'utf8')) : new Map();
    all.set(DRIVE_REMOTE, values);
    mkdirSync(dirname(this.conf), { recursive: true });
    writeFileSync(this.conf, [...all].map(([k, v]) => `[${k}]\n${Object.entries(v).map(([a, b]) => `${a} = ${b}`).join('\n')}\n`).join('\n'));
  }

  /** Copia o login do Drive que o Ludusavi/rclone já tem (só lê o rclone.conf dele). */
  importExisting(userConf: string): string {
    if (!existsSync(userConf)) throw new Error('Não achei o rclone.conf do Ludusavi');
    const drive = [...parseRcloneConf(readFileSync(userConf, 'utf8'))].find(([, v]) => v.type === 'drive' && v.token);
    if (!drive) throw new Error('O rclone.conf do Ludusavi não tem um Google Drive conectado');
    const [, v] = drive;
    this.writeSection({ type: 'drive', scope: v.scope || 'drive', token: v.token, ...(v.client_id ? { client_id: v.client_id, client_secret: v.client_secret ?? '' } : {}) });
    return drive[0];
  }

  /** Login no navegador pelo rclone ("rclone authorize drive"). */
  async login(): Promise<void> {
    const exe = this.exe();
    if (!exe) throw new Error('rclone não encontrado');
    const out = await new Promise<string>((ok, fail) => {
      const p = spawn(exe, ['authorize', 'drive'], { windowsHide: true });
      let buf = '';
      p.stdout.on('data', (d) => { buf += d; });
      p.stderr.on('data', (d) => { buf += d; });
      const timer = setTimeout(() => { p.kill(); fail(new Error('Tempo esgotado esperando o login do Google')); }, 5 * 60_000);
      p.on('exit', (code) => { clearTimeout(timer); code === 0 ? ok(buf) : fail(new Error('Login cancelado')); });
    });
    const m = out.match(/--->\s*([\s\S]*?)\s*<---/);
    const token = (m?.[1] ?? out.match(/\{"access_token".*\}/)?.[0] ?? '').trim();
    if (!token.startsWith('{')) throw new Error('O Google não devolveu o login');
    this.writeSection({ type: 'drive', scope: 'drive', token });
  }

  /** Baixa uma pasta inteira do Drive (ex.: a pasta de backup do Ludusavi) para o PC. Retorna false se a pasta não existir lá. */
  async copyDown(remoteDir: string, dest: string): Promise<boolean> {
    try {
      await this.rc(['copy', `${DRIVE_REMOTE}:${remoteDir}`, dest], 60 * 60_000);
      return true;
    } catch (e: any) {
      if (/directory not found/i.test(String(e?.stderr ?? e?.message ?? e))) return false;
      throw e;
    }
  }

  logout() { this.writeSection({ type: 'drive', scope: 'drive' }); }
}
