// Biblioteca: escaneia as pastas vigiadas, sincroniza com a Steam, aplica dados importados e busca metadados.
import type { Igdb } from '../metadata/igdb';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { EventEmitter } from 'node:events';
import { watch, type FSWatcher } from 'chokidar';
import type { ImportResult } from '@shared/types';
import type { Db } from '../db';
import { cleanGameName } from './names';
import { findExeCandidates, isInstallerOnly } from './exe';
import { detectSteamPath, listSteamApps, steamAppInstallPath } from '../steam/steamLibrary';
import { downloadImage, findBestMatch, getSteamDetails } from '../metadata/steamStore';

// Chaves dos dados importados. O Playnite e a Steam ficam separados para que as horas de contas
// compradas (que vêm com as horas do dono anterior) possam ser ignoradas.
export function importedKeyForDir(dir: string) { return `playnite:dir:${dir.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()}`; }
export function importedKeyForSteam(appId: number) { return `playnite:steam:${appId}`; }
export function importedKeyForPlaynite(playniteId: string) { return `playnite:pid:${playniteId}`; }
export function importedKeyForSteamAccount(steamId64: string, appId: number) { return `steamacct:${steamId64}:${appId}`; }

export class LibraryService extends EventEmitter {
  private fsWatcher: FSWatcher | null = null;
  private rescanTimer: NodeJS.Timeout | null = null;
  private metadataRunning = false;

  constructor(private db: Db, private imagesDir: string) { super(); }

  watchedFolders(): string[] { return this.db.getSetting<string[]>('watchedFolders', []); }

  steamPath(): string | null {
    const saved = this.db.getSetting<string | null>('steamPath', null);
    return saved && existsSync(join(saved, 'steam.exe')) ? saved : detectSteamPath();
  }

  /** Conta principal da Steam escolhida pelo usuário (só as horas da Steam dela contam). */
  mainSteamAccount(): string | null { return this.db.getSetting<string | null>('mainSteamAccount', null); }

  /**
   * Recalcula as horas de antes do launcher:
   * - ajuste manual, se o usuário definiu;
   * - senão, o maior entre o Playnite e a Steam, e as horas da Steam só valem para jogos
   *   da conta principal (conta comprada vem com as horas do dono anterior).
   */
  recomputeImported(gameId: number) {
    const r = this.db.rawGame(gameId);
    if (!r) return;
    if (r.playtime_manual != null) {
      this.db.patchRaw(gameId, { imported_seconds: Number(r.playtime_manual) });
      return;
    }
    let best = 0;
    let last = 0;
    const keys: string[] = [];
    if (r.source === 'steam' && r.steam_appid != null) keys.push(importedKeyForSteam(Number(r.steam_appid)));
    if (r.playnite_id) keys.push(importedKeyForPlaynite(String(r.playnite_id)));
    if (r.install_dir) keys.push(importedKeyForDir(String(r.install_dir)));
    for (const k of keys) {
      const imp = this.db.getImported(k);
      if (!imp) continue;
      best = Math.max(best, imp.seconds);
      last = Math.max(last, imp.lastPlayed ?? 0);
    }
    const main = this.mainSteamAccount();
    const owner = (r.steam_account ?? r.steam_owner) as string | null;
    if (r.source === 'steam' && r.steam_appid != null && main && (!owner || owner === main)) {
      const imp = this.db.getImported(importedKeyForSteamAccount(main, Number(r.steam_appid)));
      if (imp) {
        // a Steam já soma as sessões que o vigia registrou: não conta duas vezes
        const sessionsSec = Math.round(this.db.sessionsTotalMs(gameId) / 1000);
        best = Math.max(best, imp.seconds - sessionsSec);
        last = Math.max(last, imp.lastPlayed ?? 0);
      }
    }
    this.db.patchRaw(gameId, { imported_seconds: Math.max(0, best), imported_last_played: last || null });
  }

  recomputeAll() {
    for (const r of this.db.rawGames()) this.recomputeImported(Number(r.id));
    this.emit('changed');
  }

  /** Aplica favorito/zerado/capa importados e recalcula as horas. */
  applyImported(gameId: number, key: string) {
    const raw = this.db.rawGame(gameId);
    if (!raw) return false;
    this.recomputeImported(gameId);
    const imp = this.db.getImported(key);
    if (!imp) return false;
    const cols: Record<string, string | number | null> = {};
    if (imp.favorite) cols.favorite = 1;
    if (imp.completed && !raw.completed) { cols.completed = 1; cols.completed_at = Date.now(); }
    if (imp.coverFile && !raw.cover && existsSync(imp.coverFile)) cols.cover = imp.coverFile;
    this.db.patchRaw(gameId, cols);
    return true;
  }

  /** Escaneia pastas vigiadas e a Steam. */
  rescan(): ImportResult {
    const res: ImportResult = { added: 0, updated: 0, skipped: 0, messages: [] };
    this.scanFolders(res);
    this.syncSteam(res);
    if (res.added) this.emit('changed');
    this.emit('rescanned', res);
    void this.fetchMissingMetadata();
    return res;
  }

  private scanFolders(res: ImportResult) {
    const known = new Set(this.db.rawGames().filter((r) => r.install_dir).map((r) => String(r.install_dir).toLowerCase()));
    for (const root of this.watchedFolders()) {
      let subs: string[] = [];
      try { subs = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(root, e.name)); } catch {
        res.messages.push(`Não consegui ler a pasta ${root}`);
        continue;
      }
      for (const dir of subs) {
        const low = dir.toLowerCase();
        // já existe um jogo nessa pasta ou dentro dela (ex.: importado do Playnite com a subpasta)
        if (known.has(low) || [...known].some((k) => k.startsWith(low + '\\'))) continue;
        if (this.db.isIgnored(dir)) { res.skipped++; continue; }
        const name = cleanGameName(basename(dir));
        const cands = findExeCandidates(dir, name);
        if (!cands.length || isInstallerOnly(cands)) { res.skipped++; continue; }
        const exe = cands[0].path;
        const id = this.db.insertGame({ name, source: 'pasta', exePath: exe, workDir: dirname(exe), installDir: dir });
        this.applyImported(id, importedKeyForDir(dir));
        known.add(low);
        res.added++;
        res.messages.push(`Novo jogo: ${name}`);
      }
    }
    // marca como ausentes os jogos cuja pasta sumiu (e desmarca os que voltaram)
    for (const r of this.db.rawGames()) {
      if (r.source === 'steam' || !r.install_dir) continue;
      const exists = existsSync(String(r.install_dir));
      if (exists === !r.missing) continue;
      this.db.patchRaw(Number(r.id), { missing: exists ? 0 : 1 });
      res.updated++;
    }
  }

  private syncSteam(res: ImportResult) {
    const steam = this.steamPath();
    if (!steam) return;
    const apps = listSteamApps(steam);
    const seen = new Set<number>();
    for (const app of apps) {
      seen.add(app.appId);
      const dir = steamAppInstallPath(app);
      const row = this.db.findBySteamApp(app.appId);
      if (row) {
        const cols: Record<string, string | number | null> = {};
        if (String(row.install_dir ?? '') !== dir) cols.install_dir = dir;
        if (app.lastOwner && row.steam_owner !== app.lastOwner) cols.steam_owner = app.lastOwner;
        if (row.missing) cols.missing = 0;
        if (Object.keys(cols).length) { this.db.patchRaw(Number(row.id), cols); res.updated++; }
        continue;
      }
      if (this.db.isIgnored(`steam:${app.appId}`)) continue;
      const id = this.db.insertGame({ name: app.name, source: 'steam', installDir: dir, steamAppId: app.appId, steamOwner: app.lastOwner });
      this.db.patchRaw(id, { metadata_appid: app.appId });
      this.applyImported(id, importedKeyForSteam(app.appId));
      res.added++;
    }
    for (const r of this.db.rawGames()) {
      if (r.source !== 'steam' || r.missing || seen.has(Number(r.steam_appid))) continue;
      this.db.patchRaw(Number(r.id), { missing: 1 });
      res.updated++;
    }
  }

  /** Vigia as pastas: quando aparece/some uma subpasta, escaneia de novo (com folga para cópias longas). */
  startWatching() {
    void this.fsWatcher?.close();
    const folders = this.watchedFolders().filter((f) => existsSync(f));
    if (!folders.length) return;
    this.fsWatcher = watch(folders, { depth: 0, ignoreInitial: true, awaitWriteFinish: false });
    const schedule = () => {
      if (this.rescanTimer) clearTimeout(this.rescanTimer);
      this.rescanTimer = setTimeout(() => {
        const res = this.rescan();
        for (const m of res.messages.filter((x) => x.startsWith('Novo jogo'))) this.emit('toast', m);
      }, 15_000);
    };
    this.fsWatcher.on('addDir', schedule).on('unlinkDir', schedule);
  }

  stopWatching() { void this.fsWatcher?.close(); this.fsWatcher = null; }

  /**
   * Nome oficial no lugar do nome da pasta/exe: sempre quando o usuário escolhe em "Corrigir capa e dados" (manual);
   * na busca automática, só se ele não editou o nome à mão.
   */
  private nomeOficial(raw: Record<string, unknown>, nome: string | null | undefined, manual: boolean): Record<string, string | number> {
    const limpo = (nome ?? '').replace(/[™®©]/g, '').replace(/\s+/g, ' ').trim();
    if (!limpo || (!manual && raw.name_manual)) return {};
    return { name: limpo, name_manual: 0 };
  }

  /** Aplica metadados da Steam a um jogo. */
  async applyMetadata(gameId: number, appId: number, manual = false): Promise<boolean> {
    const d = await getSteamDetails(appId);
    if (!d) return false;
    const raw = this.db.rawGame(gameId);
    if (!raw) return false;
    const cover = d.coverUrl ? (await downloadImage(d.coverUrl, this.imagesDir, `${gameId}-cover.jpg`))
      ?? (d.headerUrl ? await downloadImage(d.headerUrl, this.imagesDir, `${gameId}-cover.jpg`) : null) : null;
    const hero = d.heroUrl ? await downloadImage(d.heroUrl, this.imagesDir, `${gameId}-hero.jpg`) : null;
    this.db.patchRaw(gameId, {
      ...this.nomeOficial(raw, d.name, manual),
      metadata_appid: appId,
      metadata_tried: 1,
      description: d.description,
      genres: d.genres,
      developer: d.developer,
      release_date: d.releaseDate,
      cover: cover ?? (raw.cover as string | null),
      // programas que ficam abertos o tempo todo (Wallpaper Engine...) não contam horas, a menos que o usuário ligue
      ...(!raw.metadata_tried && d.isSoftware ? { track_playtime: 0 } : {}),
      hero: hero ?? (raw.hero as string | null),
    });
    return true;
  }

  /** Segunda fonte de metadados (IGDB): jogos que não estão na Steam (console, ports, emulador). */
  private igdb: Igdb | null = null;
  setIgdb(i: Igdb | null) { this.igdb = i; }

  /** Aplica metadados da IGDB a um jogo. */
  async applyMetadataIgdb(gameId: number, igdbId: number, manual = false): Promise<boolean> {
    const d = await this.igdb?.detalhes(igdbId);
    const raw = this.db.rawGame(gameId);
    if (!d || !raw) return false;
    const cover = d.coverUrl ? await downloadImage(d.coverUrl, this.imagesDir, `${gameId}-cover.jpg`) : null;
    const hero = d.heroUrl ? await downloadImage(d.heroUrl, this.imagesDir, `${gameId}-hero.jpg`) : null;
    this.db.patchRaw(gameId, {
      ...this.nomeOficial(raw, d.name, manual),
      metadata_tried: 1,
      description: d.description,
      genres: d.genres,
      developer: d.developer,
      release_date: d.releaseDate,
      cover: cover ?? (raw.cover as string | null),
      hero: hero ?? (raw.hero as string | null),
    });
    return true;
  }

  /** Busca metadados dos jogos que ainda não tentaram (um por vez, sem martelar a Steam). */
  async fetchMissingMetadata(): Promise<number> {
    if (this.metadataRunning) return 0;
    this.metadataRunning = true;
    let done = 0;
    try {
      const pending = this.db.rawGames().filter((r) => !r.metadata_tried);
      for (const r of pending) {
        const id = Number(r.id);
        try {
          let appId = r.metadata_appid != null ? Number(r.metadata_appid) : r.steam_appid != null ? Number(r.steam_appid) : null;
          if (!appId) appId = (await findBestMatch(String(r.name)))?.appId ?? null;
          if (appId && await this.applyMetadata(id, appId)) done++;
          else {
            // não está na Steam: tenta a IGDB (console, ports, emulador)
            const g = this.igdb ? await this.igdb.achaJogo(String(r.name), null) : null;
            if (g && await this.applyMetadataIgdb(id, g.id)) done++;
            else this.db.patchRaw(id, { metadata_tried: 1 });
          }
        } catch (e) {
          console.error('[metadados]', r.name, e);
          // erro de rede: tenta de novo numa próxima vez
        }
        this.emit('changed');
        await new Promise((ok) => setTimeout(ok, 1200));
      }
    } finally {
      this.metadataRunning = false;
    }
    return done;
  }

  /** Jogo adicionado à mão (exe, .bat ou atalho). */
  addManual(exePath: string): number {
    const st = statSync(exePath);
    if (!st.isFile()) throw new Error('Não é um arquivo');
    const dir = dirname(exePath);
    const name = cleanGameName(basename(exePath).replace(/\.(exe|bat|cmd|lnk|url)$/i, ''));
    const isExe = /\.exe$/i.test(exePath);
    const id = this.db.insertGame({ name, source: 'manual', exePath, workDir: dir, installDir: isExe ? dir : null });
    void this.fetchMissingMetadata();
    return id;
  }
}
