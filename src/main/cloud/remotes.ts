// Destinos dos saves na nuvem: servidor niwzinn (SFTP) e Google Drive (API oficial).
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import SftpClient from 'ssh2-sftp-client';
import { utils as sshUtils } from 'ssh2';

export interface RemoteFile { name: string; size: number }

export interface Remote {
  id: 'niwzinn' | 'gdrive';
  label: string;
  configured(): boolean;
  list(gameDir: string): Promise<RemoteFile[]>;
  upload(gameDir: string, localFile: string, name: string): Promise<void>;
  download(gameDir: string, name: string, dest: string): Promise<void>;
  test(): Promise<string>;
}

// ---------------- SFTP ----------------

export interface SftpConfig { host: string; port: number; user: string; baseDir: string; keyFile: string }

/** Gera o par de chaves do launcher (uma vez). Retorna a chave pública. */
export function ensureSshKey(keyFile: string): string {
  if (!existsSync(keyFile)) {
    mkdirSync(dirname(keyFile), { recursive: true });
    const k = sshUtils.generateKeyPairSync('ed25519', { comment: 'niw-game-launcher' });
    writeFileSync(keyFile, k.private, { mode: 0o600 });
    writeFileSync(keyFile + '.pub', k.public + '\n');
  }
  return readFileSync(keyFile + '.pub', 'utf8').trim();
}

export class SftpRemote implements Remote {
  readonly id = 'niwzinn' as const;
  readonly label = 'Servidor niwzinn';

  constructor(private cfg: () => SftpConfig | null) {}

  configured() { const c = this.cfg(); return !!c && !!c.host && existsSync(c.keyFile); }

  private async with<T>(fn: (c: SftpClient, base: string) => Promise<T>): Promise<T> {
    const cfg = this.cfg();
    if (!cfg) throw new Error('Servidor não configurado');
    const c = new SftpClient();
    try {
      await c.connect({ host: cfg.host, port: cfg.port, username: cfg.user, privateKey: readFileSync(cfg.keyFile), readyTimeout: 15_000 });
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      if (/authentication methods failed/i.test(msg)) throw new Error('a chave do launcher ainda não foi autorizada no servidor (veja Configurações → Nuvem)');
      if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|EHOSTUNREACH|Timed out/i.test(msg)) throw new Error(`servidor ${cfg.host} fora do ar ou fora da rede`);
      throw e;
    }
    try {
      const home = await c.cwd();
      const base = cfg.baseDir.startsWith('/') ? cfg.baseDir : `${home}/${cfg.baseDir}`;
      return await fn(c, base);
    } finally {
      await c.end().catch(() => undefined);
    }
  }

  async list(gameDir: string): Promise<RemoteFile[]> {
    return this.with(async (c, base) => {
      const dir = `${base}/${gameDir}`;
      if (!(await c.exists(dir))) return [];
      return (await c.list(dir)).filter((f) => f.type === '-' && f.name.endsWith('.zip')).map((f) => ({ name: f.name, size: f.size }));
    });
  }

  async upload(gameDir: string, localFile: string, name: string) {
    await this.with(async (c, base) => {
      const dir = `${base}/${gameDir}`;
      await c.mkdir(dir, true);
      await c.fastPut(localFile, `${dir}/${name}.part`);
      if (await c.exists(`${dir}/${name}`)) await c.delete(`${dir}/${name}`);
      await c.rename(`${dir}/${name}.part`, `${dir}/${name}`);
    });
  }

  async download(gameDir: string, name: string, dest: string) {
    await this.with(async (c, base) => {
      mkdirSync(dirname(dest), { recursive: true });
      await c.fastGet(`${base}/${gameDir}/${name}`, dest + '.part');
    });
    const { renameSync } = await import('node:fs');
    renameSync(dest + '.part', dest);
  }

  async test(): Promise<string> {
    return this.with(async (c, base) => {
      await c.mkdir(base, true);
      return `Conectado. Pasta: ${base}`;
    });
  }
}

// ---------------- Google Drive ----------------

export interface DriveConfig { clientId: string; clientSecret: string }
interface DriveToken { refresh_token: string; access_token?: string; expires_at?: number }

const DRIVE = 'https://www.googleapis.com/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';

export class DriveRemote implements Remote {
  readonly id = 'gdrive' as const;
  readonly label = 'Google Drive';
  private folderCache = new Map<string, string>();

  constructor(
    private cfg: () => DriveConfig | null,
    private loadToken: () => DriveToken | null,
    private saveToken: (t: DriveToken | null) => void,
  ) {}

  configured() { return !!this.cfg()?.clientId && !!this.loadToken()?.refresh_token; }

  /** Login no navegador (fluxo de app instalado com PKCE e retorno em 127.0.0.1). */
  async authorize(openBrowser: (url: string) => void): Promise<void> {
    const cfg = this.cfg();
    if (!cfg?.clientId || !cfg.clientSecret) throw new Error('Preencha o ID e a chave secreta do cliente OAuth do Google');
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = randomBytes(12).toString('hex');
    const { code, redirect } = await new Promise<{ code: string; redirect: string }>((ok, fail) => {
      const srv = createServer((req, res) => {
        const u = new URL(req.url ?? '/', 'http://127.0.0.1');
        const c = u.searchParams.get('code');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(c ? '<h2>Pronto! Pode fechar esta aba e voltar ao Niw Game Launcher.</h2>' : '<h2>Não autorizado.</h2>');
        srv.close();
        if (c && u.searchParams.get('state') === state) ok({ code: c, redirect });
        else fail(new Error(u.searchParams.get('error') ?? 'Autorização cancelada'));
      });
      let redirect = '';
      srv.listen(0, '127.0.0.1', () => {
        const port = (srv.address() as { port: number }).port;
        redirect = `http://127.0.0.1:${port}`;
        const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
          client_id: cfg.clientId, redirect_uri: redirect, response_type: 'code',
          scope: 'https://www.googleapis.com/auth/drive.file', access_type: 'offline', prompt: 'consent',
          code_challenge: challenge, code_challenge_method: 'S256', state,
        });
        openBrowser(url);
      });
      setTimeout(() => { srv.close(); fail(new Error('Tempo esgotado esperando o login do Google')); }, 5 * 60_000);
    });
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, code, code_verifier: verifier, redirect_uri: redirect, grant_type: 'authorization_code' }),
    });
    const j: any = await r.json();
    if (!r.ok || !j.refresh_token) throw new Error(`Google recusou: ${j.error_description ?? j.error ?? r.status}`);
    this.saveToken({ refresh_token: j.refresh_token, access_token: j.access_token, expires_at: Date.now() + (j.expires_in - 60) * 1000 });
  }

  disconnect() { this.saveToken(null); this.folderCache.clear(); }

  private async accessToken(): Promise<string> {
    const t = this.loadToken();
    const cfg = this.cfg();
    if (!t?.refresh_token || !cfg) throw new Error('Google Drive não conectado');
    if (t.access_token && (t.expires_at ?? 0) > Date.now()) return t.access_token;
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }),
    });
    const j: any = await r.json();
    if (!r.ok) throw new Error(`Google Drive: ${j.error_description ?? j.error ?? r.status}`);
    this.saveToken({ ...t, access_token: j.access_token, expires_at: Date.now() + (j.expires_in - 60) * 1000 });
    return j.access_token;
  }

  private async api(path: string, init: RequestInit = {}): Promise<any> {
    const r = await fetch(path.startsWith('http') ? path : DRIVE + path, {
      ...init,
      headers: { Authorization: `Bearer ${await this.accessToken()}`, ...(init.headers ?? {}) },
      signal: AbortSignal.timeout(120_000),
    });
    if (!r.ok) throw new Error(`Google Drive: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r;
  }

  private async findOrCreateFolder(name: string, parent: string | null): Promise<string> {
    const key = `${parent ?? 'raiz'}/${name}`;
    const cached = this.folderCache.get(key);
    if (cached) return cached;
    const q = `name = '${name.replace(/'/g, "\\'")}' and mimeType = '${FOLDER}' and trashed = false` + (parent ? ` and '${parent}' in parents` : '');
    const found = await (await this.api(`/files?q=${encodeURIComponent(q)}&fields=files(id)&spaces=drive`)).json();
    let id: string = found.files?.[0]?.id;
    if (!id) {
      const created = await (await this.api('/files?fields=id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: FOLDER, ...(parent ? { parents: [parent] } : {}) }),
      })).json();
      id = created.id;
    }
    this.folderCache.set(key, id);
    return id;
  }

  private async gameFolder(gameDir: string): Promise<string> {
    const root = await this.findOrCreateFolder('NiwGameLauncher', null);
    const saves = await this.findOrCreateFolder('saves', root);
    return this.findOrCreateFolder(gameDir, saves);
  }

  private async filesIn(folder: string): Promise<{ id: string; name: string; size: string }[]> {
    const q = `'${folder}' in parents and trashed = false`;
    const j = await (await this.api(`/files?q=${encodeURIComponent(q)}&fields=files(id,name,size)&pageSize=1000`)).json();
    return j.files ?? [];
  }

  async list(gameDir: string): Promise<RemoteFile[]> {
    const folder = await this.gameFolder(gameDir);
    return (await this.filesIn(folder)).filter((f) => f.name.endsWith('.zip')).map((f) => ({ name: f.name, size: Number(f.size ?? 0) }));
  }

  async upload(gameDir: string, localFile: string, name: string) {
    const folder = await this.gameFolder(gameDir);
    if ((await this.filesIn(folder)).some((f) => f.name === name)) return;
    const boundary = 'niwgl' + randomBytes(8).toString('hex');
    const meta = JSON.stringify({ name, parents: [folder] });
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/zip\r\n\r\n`),
      readFileSync(localFile),
      Buffer.from(`\r\n--${boundary}--`),
    ]);
    if (statSync(localFile).size > 200 * 1024 * 1024) throw new Error('Save grande demais para envio simples (>200 MB)');
    await this.api('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body,
    });
  }

  async download(gameDir: string, name: string, dest: string) {
    const folder = await this.gameFolder(gameDir);
    const f = (await this.filesIn(folder)).find((x) => x.name === name);
    if (!f) throw new Error(`Arquivo ${name} não está no Drive`);
    const r = await this.api(`/files/${f.id}?alt=media`);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  }

  async test(): Promise<string> {
    await this.findOrCreateFolder('saves', await this.findOrCreateFolder('NiwGameLauncher', null));
    return 'Conectado. Pasta: NiwGameLauncher/saves no seu Drive';
  }
}
