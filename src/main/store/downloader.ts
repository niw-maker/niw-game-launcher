// Downloads da loja feitos pelo próprio launcher (HTTP com retomada), sem programas externos.
// Magnets abrem no programa de torrent do Windows; hosts que exigem navegador abrem no navegador.
import { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import type { DownloadItem } from '@shared/types';
import type { Db } from '../db';
import type { Aria2 } from './aria2';
import { resolveWithDebrid, type DebridId } from './debrid';

const run = promisify(execFile);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36';
const MAX_PARALLEL = 2;

export type ResolvedUri =
  | { kind: 'http'; url: string; host: string }
  | { kind: 'externo'; url: string; reason: string };

/** Ordem de preferência dos links de um item. */
export function uriRank(u: string): number {
  if (/pixeldrain\.com\/u\//i.test(u)) return 0;
  if (/mediafire\.com\/file\//i.test(u)) return 1;
  if (/^https?:\/\/.*\.(zip|rar|7z|iso|exe|bin)(\?|$)/i.test(u)) return 2;
  if (/^magnet:/i.test(u)) return 3;
  return 9;
}

export async function resolveUri(u: string, fetcher: typeof fetch = fetch): Promise<ResolvedUri> {
  if (/^magnet:/i.test(u)) return { kind: 'externo', url: u, reason: 'o motor de torrent não está disponível: abre no seu programa de torrent' };
  const pd = u.match(/pixeldrain\.com\/u\/([A-Za-z0-9]+)/i);
  if (pd) return { kind: 'http', url: `https://pixeldrain.com/api/file/${pd[1]}?download`, host: 'pixeldrain' };
  if (/mediafire\.com\/file\//i.test(u)) {
    const r = await fetcher(u, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000) });
    const html = await r.text();
    const m = html.match(/href="(https?:\/\/download[^"]*mediafire\.com\/[^"]+)"/i) ?? html.match(/aria-label="Download file"[^>]*href="([^"]+)"/i);
    if (m) return { kind: 'http', url: m[1], host: 'mediafire' };
    return { kind: 'externo', url: u, reason: 'o MediaFire não entregou o link direto: abre no navegador' };
  }
  if (/^https?:\/\/.*\.(zip|rar|7z|iso|exe|bin)(\?|$)/i.test(u)) return { kind: 'http', url: u, host: new URL(u).hostname };
  return { kind: 'externo', url: u, reason: 'este site precisa do navegador' };
}

export function fileNameFrom(contentDisposition: string | null, url: string): string {
  let name = '';
  const cd = contentDisposition ?? '';
  const star = cd.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i);
  const plain = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (star) { try { name = decodeURIComponent(star[1].trim().replace(/^"|"$/g, '')); } catch { /* ignora */ } }
  if (!name && plain) name = plain[1].trim();
  if (!name) { try { name = decodeURIComponent(basename(new URL(url).pathname)); } catch { name = 'download'; } }
  name = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'download';
  return name.slice(0, 180);
}

interface Live { controller: AbortController; speed: number; lastBytes: number; lastTime: number }

/** O que o launcher precisa de um download feito pela janela de navegador (Electron DownloadItem). */
export interface ItemNavegador {
  getFilename(): string; getURL(): string; getTotalBytes(): number; getReceivedBytes(): number; getSavePath(): string;
  setSavePath(p: string): void; pause(): void; resume(): void; cancel(): void; canResume(): boolean;
  on(ev: 'updated', f: (e: unknown, state: 'progressing' | 'interrupted') => void): unknown;
  on(ev: 'done', f: (e: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void): unknown;
}

/** Só arquivos de jogo/repack entram (anúncios do site podem tentar baixar outras coisas). */
export const EXT_ACEITAS = /\.(zip|rar|7z|iso|exe|bin|r\d\d|\d{3}|tar|gz|torrent)$/i;

export function isTorrentUri(u: string) {
  return /^magnet:/i.test(u) || /^https?:\/\/[^?#]+\.torrent(\?|#|$)/i.test(u);
}

export class Downloader extends EventEmitter {
  private live = new Map<number, Live>();
  /** Velocidade dos torrents (vem do aria2). */
  private torrentSpeed = new Map<number, number>();
  private poller: NodeJS.Timeout | null = null;

  constructor(private db: Db, private dir: () => string, private aria2: Aria2 | null = null, private debridToken: (s: DebridId) => string | null = () => null) {
    super();
    // downloads HTTP que estavam baixando quando o launcher fechou voltam para a fila
    // (os torrents continuam pela sessão salva do aria2)
    db.sql.prepare(`UPDATE downloads SET status = 'na fila' WHERE status IN ('baixando', 'preparando') AND COALESCE(kind, 'http') IN ('http', 'debrid')`).run();
    // os feitos pela janela de navegador não continuam depois de fechar o launcher
    db.sql.prepare(`UPDATE downloads SET status = 'erro', error = 'O download parou quando o launcher fechou: baixe de novo pela loja' WHERE status IN ('baixando', 'pausado') AND kind = 'navegador'`).run();
    if (this.aria2) this.poller = setInterval(() => void this.pollTorrents(), 1000);
  }

  torrentsAvailable() { return !!this.aria2?.available(); }

  /** Downloads feitos pela janela de navegador do launcher (sites que só baixam pelo navegador, como o gofile). */
  private nav = new Map<number, { item: ItemNavegador; speed: number; lastBytes: number; lastTime: number }>();

  /**
   * Assume um download que o usuário iniciou no site, dentro da janela do launcher: salva na pasta de repacks,
   * aparece na aba Downloads e, no fim, descompacta e avisa para instalar como os outros. Devolve o id ou null
   * se o arquivo não for de jogo (cancelado).
   */
  adotar(title: string, source: string, pagina: string, item: ItemNavegador): number | null {
    const nome = item.getFilename().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 180) || 'download';
    if (!EXT_ACEITAS.test(nome)) { item.cancel(); return null; }
    const dir = this.dir();
    mkdirSync(dir, { recursive: true });
    let destino = join(dir, nome);
    for (let i = 2; existsSync(destino); i++) destino = join(dir, `${nome.slice(0, -extname(nome).length)} (${i})${extname(nome)}`);
    item.setSavePath(destino);
    const id = Number(this.db.sql.prepare(`INSERT INTO downloads(title, source, uri, url, file, total, status, done, created, kind) VALUES(?, ?, ?, ?, ?, ?, 'baixando', 0, ?, 'navegador')`)
      .run(title, source, pagina, item.getURL(), destino, item.getTotalBytes() || null, Date.now()).lastInsertRowid);
    const st = { item, speed: 0, lastBytes: 0, lastTime: Date.now() };
    this.nav.set(id, st);
    this.emit('changed');
    let ultimoAviso = 0;
    item.on('updated', (_e, estado) => {
      const agora = Date.now(), rec = item.getReceivedBytes();
      if (agora - st.lastTime >= 1000) { st.speed = ((rec - st.lastBytes) * 1000) / (agora - st.lastTime); st.lastBytes = rec; st.lastTime = agora; }
      if (estado === 'interrupted') { this.set(id, { status: 'erro', error: 'O site interrompeu o download' }); return; }
      if (agora - ultimoAviso > 1000) { ultimoAviso = agora; this.set(id, { done: rec, total: item.getTotalBytes() || null }); }
    });
    item.on('done', (_e, estado) => {
      this.nav.delete(id);
      if (estado === 'completed') { this.set(id, { done: item.getReceivedBytes(), file: item.getSavePath(), finished: Date.now() }); void this.postProcess(id, item.getSavePath()); }
      else if (this.row(id)) this.set(id, { status: 'erro', error: estado === 'cancelled' ? 'Download cancelado' : 'O site interrompeu o download' });
    });
    return id;
  }

  private async addTorrent(title: string, source: string, uri: string): Promise<number> {
    const gid = await this.aria2!.addUri(uri);
    const id = Number(this.db.sql.prepare(`INSERT INTO downloads(title, source, uri, url, status, done, created, kind, gid) VALUES(?, ?, ?, ?, 'baixando', 0, ?, 'torrent', ?)`)
      .run(title, source, uri, uri, Date.now(), gid).lastInsertRowid);
    this.emit('changed');
    return id;
  }

  /** Atualiza o estado dos torrents a partir do aria2. */
  private async pollTorrents() {
    const rows = this.db.sql.prepare(`SELECT * FROM downloads WHERE kind = 'torrent' AND status IN ('baixando', 'na fila')`).all() as any[];
    if (!rows.length || !this.aria2) return;
    for (const r of rows) {
      const id = Number(r.id);
      try {
        let st = await this.aria2.status(String(r.gid));
        // magnet: o primeiro gid só baixa os metadados; o download de verdade vem no followedBy
        if (st.status === 'complete' && st.followedBy?.length) {
          this.set(id, { gid: st.followedBy[0] });
          st = await this.aria2.status(st.followedBy[0]);
        }
        const name = st.bittorrent?.info?.name;
        const folder = name ? join(st.dir, name) : st.files?.[0]?.path ?? null;
        const total = Number(st.totalLength) || null;
        const done = Number(st.completedLength) || 0;
        this.torrentSpeed.set(id, Number(st.downloadSpeed) || 0);
        if (st.status === 'complete') {
          this.torrentSpeed.delete(id);
          this.set(id, { status: 'concluído', done: total ?? done, total, file: folder, extracted_dir: folder && existsSync(folder) && statSync(folder).isDirectory() ? folder : null, finished: Date.now() });
          this.emit('done', id);
        } else if (st.status === 'error') {
          this.set(id, { status: 'erro', error: st.errorMessage || 'erro no torrent' });
        } else if (st.status === 'paused') {
          this.set(id, { status: 'pausado', done, total });
        } else {
          const label = !name && !total ? 'na fila' : 'baixando';
          this.db.sql.prepare('UPDATE downloads SET done = ?, total = ?, file = COALESCE(?, file), status = ? WHERE id = ?').run(done, total, folder, label === 'na fila' ? 'baixando' : label, id);
          this.emit('changed');
        }
      } catch (e: any) {
        if (process.env.NIWGL_DEBUG) console.error('[torrent]', id, e?.message ?? e);
        if (/not found/i.test(String(e?.message))) this.set(id, { status: 'erro', error: 'o torrent sumiu do motor de download; use Continuar para recomeçar' });
      }
    }
  }

  list(): DownloadItem[] {
    return (this.db.sql.prepare('SELECT * FROM downloads ORDER BY id DESC').all() as any[]).map((r) => ({
      id: Number(r.id), title: String(r.title), source: String(r.source ?? ''), status: r.status, error: r.error ?? null,
      file: r.file ?? null, total: r.total == null ? null : Number(r.total), done: Number(r.done ?? 0),
      note: r.note ?? null, kind: r.kind ?? 'http',
      speed: this.live.get(Number(r.id))?.speed ?? this.torrentSpeed.get(Number(r.id)) ?? this.nav.get(Number(r.id))?.speed ?? 0, createdAt: Number(r.created), extractedDir: r.extracted_dir ?? null,
    }));
  }

  private row(id: number): any { return this.db.sql.prepare('SELECT * FROM downloads WHERE id = ?').get(id); }
  private set(id: number, cols: Record<string, string | number | null>) {
    const keys = Object.keys(cols);
    this.db.sql.prepare(`UPDATE downloads SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => cols[k]), id);
    this.emit('changed');
  }

  /** Escolhe o melhor link do item; links que o launcher não baixa sozinho voltam como "externo". */
  /** Pasta onde os downloads ficam. */
  pasta(): string { return this.dir(); }

  async add(title: string, source: string, uris: string[]): Promise<{ id?: number; external?: Extract<ResolvedUri, { kind: 'externo' }> }> {
    const sorted = [...uris].sort((a, b) => uriRank(a) - uriRank(b));
    let firstExternal: Extract<ResolvedUri, { kind: 'externo' }> | null = null;
    for (const u of sorted) {
      if (isTorrentUri(u) && this.torrentsAvailable()) {
        try { return { id: await this.addTorrent(title, source, u) }; } catch { /* tenta o próximo link */ }
        continue;
      }
      try {
        const r = await resolveUri(u);
        if (r.kind === 'http') {
          const id = Number(this.db.sql.prepare(`INSERT INTO downloads(title, source, uri, url, status, done, created) VALUES(?, ?, ?, ?, 'na fila', 0, ?)`)
            .run(title, source, u, r.url, Date.now()).lastInsertRowid);
          this.emit('changed');
          this.pump();
          return { id };
        }
        firstExternal ??= r;
      } catch { /* tenta o próximo link */ }
    }
    return { external: firstExternal ?? { kind: 'externo', url: sorted[0], reason: 'nenhum link pôde ser resolvido' } };
  }

  /** Baixa pelo Real-Debrid/TorBox: prefere o magnet; senão o link de site. */
  addDebrid(title: string, source: string, uris: string[], service: DebridId): number {
    if (!this.debridToken(service)) throw new Error('Cole o token da conta em Configurações → Real-Debrid e TorBox');
    const uri = uris.find((u) => /^magnet:/i.test(u)) ?? uris.find((u) => /^https?:/i.test(u));
    if (!uri) throw new Error('Esta opção não tem link que o serviço aceite');
    const id = Number(this.db.sql.prepare(`INSERT INTO downloads(title, source, uri, status, done, created, kind, gid) VALUES(?, ?, ?, 'na fila', 0, ?, 'debrid', ?)`)
      .run(title, source, uri, Date.now(), service).lastInsertRowid);
    this.emit('changed');
    this.pump();
    return id;
  }

  pump() {
    const running = this.live.size;
    if (running >= MAX_PARALLEL) return;
    const next = this.db.sql.prepare(`SELECT id FROM downloads WHERE status = 'na fila' ORDER BY id LIMIT ?`).all(MAX_PARALLEL - running) as any[];
    for (const n of next) void this.runOne(Number(n.id));
  }

  pause(id: number) {
    const r = this.row(id);
    const st = r?.status;
    if (st !== 'baixando' && st !== 'na fila' && st !== 'preparando') return; // já terminou ou parou
    if (r.kind === 'torrent') { void this.aria2?.pause(String(r.gid)).catch(() => undefined); this.torrentSpeed.delete(id); }
    if (r.kind === 'navegador') { this.nav.get(id)?.item.pause(); this.set(id, { status: 'pausado' }); return; }
    this.live.get(id)?.controller.abort();
    this.set(id, { status: 'pausado' });
  }

  resume(id: number) {
    const r = this.row(id);
    if (r?.kind === 'navegador') {
      const n = this.nav.get(id);
      if (n?.item.canResume()) { n.item.resume(); this.set(id, { status: 'baixando', error: null }); }
      else this.set(id, { status: 'erro', error: 'Não dá para continuar este download: baixe de novo pela loja' });
      return;
    }
    if (r?.kind === 'torrent' && this.aria2) {
      void (async () => {
        try {
          await this.aria2!.unpause(String(r.gid));
        } catch {
          // o aria2 não tem mais esse torrent (erro ou removido): começa de novo, aproveitando o que já baixou
          try { this.set(id, { gid: await this.aria2!.addUri(String(r.uri)) }); } catch (e: any) { this.set(id, { status: 'erro', error: String(e?.message ?? e) }); return; }
        }
        this.set(id, { status: 'baixando', error: null });
      })();
      return;
    }
    this.set(id, { status: 'na fila', error: null });
    this.pump();
  }

  async remove(id: number, deleteFiles: boolean) {
    this.live.get(id)?.controller.abort();
    const nv = this.nav.get(id);
    if (nv) { this.nav.delete(id); nv.item.cancel(); }
    const r = this.row(id);
    // torrent: espera o aria2 parar e soltar os arquivos antes de apagar
    if (r?.kind === 'torrent') { await this.aria2?.remove(String(r.gid)); this.torrentSpeed.delete(id); }
    if (deleteFiles && r?.file) {
      rmSync(r.file, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); // torrent: pasta inteira
      rmSync(r.file + '.aria2', { force: true });
      rmSync(r.file + '.part', { force: true });
      if (r.extracted_dir) rmSync(r.extracted_dir, { recursive: true, force: true });
    }
    this.db.sql.prepare('DELETE FROM downloads WHERE id = ?').run(id);
    this.emit('changed');
  }

  private async runOne(id: number) {
    const r = this.row(id);
    if (!r || this.live.has(id)) return;
    const controller = new AbortController();
    const live: Live = { controller, speed: 0, lastBytes: Number(r.done ?? 0), lastTime: Date.now() };
    this.live.set(id, live);
    this.set(id, { status: 'baixando', error: null });
    try {
      // Real-Debrid/TorBox: primeiro o serviço baixa nos servidores dele e devolve os links diretos
      if (r.kind === 'debrid' && !r.url) {
        const service = String(r.gid) as DebridId;
        const token = this.debridToken(service);
        if (!token) throw new Error('token do serviço não configurado');
        this.set(id, { status: 'preparando', note: 'enviando para o serviço…' });
        const urls = await resolveWithDebrid(service, token, String(r.uri), (note) => this.set(id, { note }), controller.signal);
        if (!urls.length) throw new Error('o serviço não devolveu nenhum arquivo');
        // vários arquivos: todos numa subpasta com o nome do jogo, um download por arquivo
        const subdir = urls.length > 1 ? fileNameFrom(null, 'x://x/' + encodeURIComponent(String(r.title))) : null;
        this.db.sql.prepare('UPDATE downloads SET url = ?, subdir = ?, note = NULL, status = ? WHERE id = ?').run(urls[0], subdir, 'baixando', id);
        urls.slice(1).forEach((u, i) => {
          this.db.sql.prepare(`INSERT INTO downloads(title, source, uri, url, status, done, created, kind, subdir) VALUES(?, ?, ?, ?, 'na fila', 0, ?, 'http', ?)`)
            .run(`${r.title} (parte ${i + 2}/${urls.length})`, r.source, u, u, Date.now(), subdir);
        });
        r.url = urls[0];
        r.subdir = subdir;
      }
      let url = String(r.url);
      // links do MediaFire expiram: resolve de novo a cada tentativa
      if (/mediafire\.com\/file\//i.test(String(r.uri))) {
        const res = await resolveUri(String(r.uri));
        if (res.kind === 'http') url = res.url;
      }
      const dir = r.subdir ? join(this.dir(), String(r.subdir)) : this.dir();
      mkdirSync(dir, { recursive: true });
      let file: string | null = r.file ?? null;
      const have = file && existsSync(file + '.part') ? statSync(file + '.part').size : 0;
      const resp = await fetch(url, { headers: { 'User-Agent': UA, ...(have ? { Range: `bytes=${have}-` } : {}) }, signal: controller.signal, redirect: 'follow' });
      if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
      if (/text\/html/i.test(resp.headers.get('content-type') ?? '')) throw new Error('o site devolveu uma página em vez do arquivo (limite de download ou captcha)');
      if (!file) {
        file = join(dir, fileNameFrom(resp.headers.get('content-disposition'), resp.url || url));
        if (existsSync(file)) file = file.replace(/(\.[^.]+)?$/, `-${id}$1`);
      }
      const resumed = resp.status === 206 && have > 0;
      const length = Number(resp.headers.get('content-length') ?? 0);
      const total = length ? (resumed ? have + length : length) : null;
      this.set(id, { file, total });
      let done = resumed ? have : 0;
      const out = createWriteStream(file + '.part', { flags: resumed ? 'a' : 'w' });
      let lastSave = 0;
      for await (const chunk of Readable.fromWeb(resp.body as any)) {
        if (!out.write(chunk)) await new Promise<void>((ok) => out.once('drain', () => ok()));
        done += (chunk as Buffer).length;
        const now = Date.now();
        if (now - live.lastTime >= 1000) {
          live.speed = ((done - live.lastBytes) * 1000) / (now - live.lastTime);
          live.lastBytes = done;
          live.lastTime = now;
        }
        if (now - lastSave >= 1000) { lastSave = now; this.set(id, { done }); }
      }
      await new Promise<void>((ok, fail) => out.end((err?: Error | null) => (err ? fail(err) : ok())));
      renameSync(file + '.part', file);
      this.set(id, { done, total: total ?? done, status: 'extraindo', finished: Date.now() });
      this.live.delete(id);
      await this.postProcess(id, file);
    } catch (e: any) {
      if (controller.signal.aborted) { this.live.delete(id); this.emit('changed'); this.pump(); return; }
      this.set(id, { status: 'erro', error: String(e?.message ?? e) });
    } finally {
      this.live.delete(id);
      this.pump();
    }
  }

  /** Descompacta .zip/.rar/.7z com o tar do próprio Windows e acha o instalador. */
  private async postProcess(id: number, file: string) {
    const ext = extname(file).toLowerCase();
    if (!['.zip', '.rar', '.7z'].includes(ext) || /\.part0*[2-9]\d*\.rar$/i.test(file)) {
      this.set(id, { status: 'concluído' });
      this.emit('done', id);
      return;
    }
    const dest = file.slice(0, -ext.length);
    try {
      mkdirSync(dest, { recursive: true });
      await run(join(process.env.WINDIR ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', file, '-C', dest], { windowsHide: true, timeout: 60 * 60_000 });
      this.set(id, { status: 'concluído', extracted_dir: dest });
    } catch (e: any) {
      this.set(id, { status: 'concluído', error: `Não consegui descompactar (${String(e?.message ?? e).slice(0, 120)}). Abra a pasta e descompacte à mão.` });
    }
    this.emit('done', id);
  }

  /** Procura o instalador (setup.exe) dentro do que foi baixado. */
  findInstaller(id: number): string | null {
    const r = this.row(id);
    if (!r) return null;
    const roots = [r.extracted_dir, r.file && /\.exe$/i.test(r.file) ? r.file : null].filter(Boolean) as string[];
    for (const root of roots) {
      if (/\.exe$/i.test(root)) return root;
      const stack: [string, number][] = [[root, 0]];
      while (stack.length) {
        const [d, depth] = stack.shift()!;
        let ents: import('node:fs').Dirent[] = [];
        try { ents = readdirSync(d, { withFileTypes: true }); } catch { continue; }
        const setup = ents.find((e) => e.isFile() && /^setup.*\.exe$/i.test(e.name));
        if (setup) return join(d, setup.name);
        if (depth < 3) for (const e of ents) if (e.isDirectory()) stack.push([join(d, e.name), depth + 1]);
      }
    }
    return null;
  }

  /** Verifica com o Windows Defender e abre o instalador. */
  async install(id: number): Promise<{ ok: boolean; message: string }> {
    const r = this.row(id);
    if (!r) return { ok: false, message: 'Download não encontrado' };
    const setup = this.findInstaller(id);
    if (!setup) return { ok: false, message: 'Não achei um setup.exe. Use "Abrir pasta" e veja o conteúdo.' };
    const target = r.extracted_dir ?? r.file;
    const mp = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Windows Defender', 'MpCmdRun.exe');
    if (existsSync(mp)) {
      this.set(id, { status: 'verificando' });
      try {
        await run(mp, ['-Scan', '-ScanType', '3', '-File', target, '-DisableRemediation'], { windowsHide: true, timeout: 30 * 60_000 });
      } catch (e: any) {
        if (e?.code === 2) {
          this.set(id, { status: 'concluído', error: 'O Windows Defender encontrou uma ameaça. A instalação foi cancelada.' });
          return { ok: false, message: 'O Windows Defender encontrou uma ameaça nos arquivos. Não instalei.' };
        }
      }
      this.set(id, { status: 'concluído' });
    }
    spawn(setup, [], { cwd: join(setup, '..'), detached: true, stdio: 'ignore' }).unref();
    return { ok: true, message: 'Instalador aberto. Escolha como pasta de destino uma das suas pastas vigiadas para o jogo aparecer sozinho na biblioteca.' };
  }

  async stopAll() {
    if (this.poller) clearInterval(this.poller);
    for (const l of this.live.values()) l.controller.abort();
    await this.aria2?.stop();
  }
}
