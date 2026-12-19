// Banco SQLite (node:sqlite embutido no Electron/Node, sem módulo nativo para compilar).
import { DatabaseSync } from 'node:sqlite';
import type { DailyPlaytime, Game, GameSource, Session } from '@shared/types';

const TWO_WEEKS = 14 * 24 * 3600 * 1000;
/** Duas sessões separadas por menos que isso viram uma só. */
export const SESSION_MERGE_GAP = 2 * 60 * 1000;

const MIGRATIONS: string[] = [
  `CREATE TABLE games (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL,
     source TEXT NOT NULL,
     exe_path TEXT, args TEXT, work_dir TEXT,
     install_dir TEXT,
     steam_appid INTEGER,
     steam_owner TEXT,
     favorite INTEGER NOT NULL DEFAULT 0,
     completed INTEGER NOT NULL DEFAULT 0,
     completed_at INTEGER,
     hidden INTEGER NOT NULL DEFAULT 0,
     track_playtime INTEGER NOT NULL DEFAULT 1,
     cover TEXT, hero TEXT, description TEXT, genres TEXT, developer TEXT, release_date TEXT,
     metadata_appid INTEGER,
     metadata_tried INTEGER NOT NULL DEFAULT 0,
     imported_seconds INTEGER NOT NULL DEFAULT 0,
     imported_last_played INTEGER,
     playnite_id TEXT,
     added_at INTEGER NOT NULL,
     missing INTEGER NOT NULL DEFAULT 0
   );
   CREATE INDEX games_steam ON games(steam_appid);
   CREATE INDEX games_dir ON games(install_dir COLLATE NOCASE);
   CREATE TABLE sessions (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     game_id INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
     start INTEGER NOT NULL,
     end INTEGER NOT NULL,
     source TEXT NOT NULL
   );
   CREATE INDEX sessions_game ON sessions(game_id, start);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE ignored_paths (path TEXT PRIMARY KEY);`,
  // dados importados (Playnite, Steam) guardados por chave, para valer também
  // para jogos que só forem instalados depois: 'steam:<appid>' ou 'dir:<pasta minúscula>'
  `CREATE TABLE imported (
     key TEXT PRIMARY KEY,
     seconds INTEGER NOT NULL DEFAULT 0,
     last_played INTEGER,
     favorite INTEGER NOT NULL DEFAULT 0,
     completed INTEGER NOT NULL DEFAULT 0,
     cover_file TEXT
   );`,
  `ALTER TABLE games ADD COLUMN steam_account TEXT;`,
  `ALTER TABLE games ADD COLUMN save_paths TEXT;`,
  // loja: fontes no formato do Hydra, itens e downloads
  `CREATE TABLE store_sources (
     id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, url TEXT NOT NULL UNIQUE,
     enabled INTEGER NOT NULL DEFAULT 1, last_fetch INTEGER, last_error TEXT, item_count INTEGER NOT NULL DEFAULT 0
   );
   CREATE TABLE store_items (
     id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER NOT NULL, title TEXT NOT NULL, grp TEXT NOT NULL,
     uris TEXT NOT NULL, upload_date TEXT, file_size TEXT, size_bytes INTEGER
   );
   CREATE INDEX store_items_grp ON store_items(grp);
   CREATE INDEX store_items_source ON store_items(source_id);
   CREATE TABLE downloads (
     id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, source TEXT, uri TEXT NOT NULL, url TEXT,
     file TEXT, total INTEGER, done INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL, error TEXT,
     created INTEGER NOT NULL, finished INTEGER, extracted_dir TEXT
   );`,
  // horas importadas separadas por origem (reimportadas na abertura), ajuste manual e fontes pela API do Hydra
  `DELETE FROM imported;
   ALTER TABLE games ADD COLUMN playtime_manual INTEGER;
   ALTER TABLE store_sources ADD COLUMN hydra_id TEXT;`,
  // torrents pelo aria2 embutido
  `ALTER TABLE downloads ADD COLUMN kind TEXT;
   ALTER TABLE downloads ADD COLUMN gid TEXT;`,
  // jogos da Steam principal (lista vinda do Playnite), para mostrar e instalar os que não estão no PC;
  // reimporta o Playnite para trazer as tags "zerado"
  `CREATE TABLE steam_owned (appid INTEGER PRIMARY KEY, name TEXT NOT NULL, family INTEGER NOT NULL DEFAULT 0, playnite_id TEXT, updated INTEGER);
   DELETE FROM settings WHERE key = 'importV2';`,
  // Real-Debrid/TorBox: subpasta (resultado com vários arquivos) e mensagem de andamento
  `ALTER TABLE downloads ADD COLUMN subdir TEXT;
   ALTER TABLE downloads ADD COLUMN note TEXT;`,
  // tags do usuário (as fixas favorito/zerado ficam nas colunas do jogo ou, para jogos da loja, como tags -1/-2),
  // marcações por item ('game:<id>' ou 'app:<appid>') e a lista de jogos de cada conta Steam
  `CREATE TABLE tags (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE, color TEXT);
   CREATE TABLE item_tags (tag_id INTEGER NOT NULL, item_key TEXT NOT NULL, PRIMARY KEY (tag_id, item_key));
   CREATE INDEX item_tags_key ON item_tags(item_key);
   CREATE TABLE account_games (steam_id TEXT NOT NULL, appid INTEGER NOT NULL, name TEXT NOT NULL, origin TEXT NOT NULL, updated INTEGER, PRIMARY KEY (steam_id, appid));
   INSERT OR IGNORE INTO account_games(steam_id, appid, name, origin, updated)
     SELECT COALESCE((SELECT json_extract(value, '$') FROM settings WHERE key = 'mainSteamAccount'), 'principal'), appid, name, 'playnite', updated FROM steam_owned;`,
  // nome dos jogos marcados na loja (para a "Minha lista")
  `CREATE TABLE app_names (appid INTEGER PRIMARY KEY, name TEXT NOT NULL);`,
  // nome editado à mão pelo usuário: os metadados automáticos não trocam
  `ALTER TABLE games ADD COLUMN name_manual INTEGER NOT NULL DEFAULT 0;`,
];

/** Tags fixas guardadas em item_tags para jogos da loja (que ainda não estão na biblioteca). */
export const TAG_FAVORITO = -1;
export const TAG_ZERADO = -2;

export interface ImportedData {
  key: string;
  seconds: number;
  lastPlayed: number | null;
  favorite: boolean;
  completed: boolean;
  coverFile: string | null;
}

type Row = Record<string, unknown>;
export type GameRow = Row;

export class Db {
  readonly sql: DatabaseSync;

  constructor(file: string) {
    this.sql = new DatabaseSync(file);
    this.sql.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    const version = Number((this.sql.prepare('PRAGMA user_version').get() as Row).user_version);
    for (let v = version; v < MIGRATIONS.length; v++) {
      this.sql.exec('BEGIN');
      this.sql.exec(MIGRATIONS[v]);
      this.sql.exec(`PRAGMA user_version = ${v + 1}`);
      this.sql.exec('COMMIT');
    }
  }

  close() { this.sql.close(); }

  // ---------- configurações ----------
  getSetting<T>(key: string, fallback: T): T {
    const row = this.sql.prepare('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined;
    if (!row) return fallback;
    try { return JSON.parse(String(row.value)) as T; } catch { return fallback; }
  }

  setSetting(key: string, value: unknown) {
    this.sql.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  // ---------- jogos ----------
  private toGame(r: Row, now = Date.now()): Game {
    const id = Number(r.id);
    const since = now - TWO_WEEKS;
    const agg = this.sql.prepare(
      `SELECT COALESCE(SUM(end - start), 0) AS total,
              COALESCE(SUM(CASE WHEN end > ? THEN end - MAX(start, ?) ELSE 0 END), 0) AS recent,
              MAX(end) AS last
         FROM sessions WHERE game_id = ?`,
    ).get(since, since, id) as Row;
    const lastSession = agg.last == null ? 0 : Number(agg.last);
    // tags: do próprio jogo e do appid dele (marcações feitas na loja ou na lista da conta Steam)
    const appId = (r.steam_appid ?? r.metadata_appid) as number | null;
    const tagRows = this.sql.prepare('SELECT tag_id FROM item_tags WHERE item_key = ? OR item_key = ?').all(`game:${id}`, appId != null ? `app:${appId}` : '-') as Row[];
    const tagIds = tagRows.map((t) => Number(t.tag_id));
    const importedLast = r.imported_last_played == null ? 0 : Number(r.imported_last_played);
    return {
      id,
      name: String(r.name),
      source: r.source as GameSource,
      exePath: (r.exe_path as string) ?? null,
      args: (r.args as string) ?? null,
      workDir: (r.work_dir as string) ?? null,
      installDir: (r.install_dir as string) ?? null,
      steamAppId: r.steam_appid == null ? null : Number(r.steam_appid),
      steamOwner: (r.steam_owner as string) ?? null,
      steamAccount: (r.steam_account as string) ?? null,
      playtimeManual: r.playtime_manual == null ? null : Number(r.playtime_manual),
      importedSeconds: Number(r.imported_seconds),
      favorite: !!r.favorite || tagIds.includes(TAG_FAVORITO),
      completed: !!r.completed || tagIds.includes(TAG_ZERADO),
      tags: [...new Set(tagIds.filter((t) => t > 0))],
      completedAt: r.completed_at == null ? null : Number(r.completed_at),
      hidden: !!r.hidden,
      trackPlaytime: !!r.track_playtime,
      cover: (r.cover as string) ?? null,
      hero: (r.hero as string) ?? null,
      description: (r.description as string) ?? null,
      genres: (r.genres as string) ?? null,
      developer: (r.developer as string) ?? null,
      releaseDate: (r.release_date as string) ?? null,
      metadataAppId: r.metadata_appid == null ? null : Number(r.metadata_appid),
      addedAt: Number(r.added_at),
      missing: !!r.missing,
      playtimeSeconds: Number(r.imported_seconds) + Math.round(Number(agg.total) / 1000),
      recentSeconds: Math.round(Number(agg.recent) / 1000),
      lastPlayed: Math.max(lastSession, importedLast) || null,
      running: false,
    };
  }

  listGames(): Game[] {
    const now = Date.now();
    return (this.sql.prepare('SELECT * FROM games ORDER BY name COLLATE NOCASE').all() as Row[]).map((r) => this.toGame(r, now));
  }

  getGame(id: number): Game | null {
    const r = this.rawGame(id);
    return r ? this.toGame(r) : null;
  }

  rawGame(id: number): Row | undefined {
    return this.sql.prepare('SELECT * FROM games WHERE id = ?').get(id) as Row | undefined;
  }

  rawGames(): Row[] {
    return this.sql.prepare('SELECT * FROM games').all() as Row[];
  }

  findByInstallDir(dir: string): Row | undefined {
    return this.sql.prepare('SELECT * FROM games WHERE install_dir = ? COLLATE NOCASE').get(dir) as Row | undefined;
  }

  findBySteamApp(appId: number): Row | undefined {
    return this.sql.prepare(`SELECT * FROM games WHERE steam_appid = ? AND source = 'steam'`).get(appId) as Row | undefined;
  }

  findByPlayniteId(pid: string): Row | undefined {
    return this.sql.prepare('SELECT * FROM games WHERE playnite_id = ?').get(pid) as Row | undefined;
  }

  insertGame(g: {
    name: string; source: GameSource; exePath?: string | null; args?: string | null; workDir?: string | null;
    installDir?: string | null; steamAppId?: number | null; steamOwner?: string | null; playniteId?: string | null;
  }): number {
    const res = this.sql.prepare(
      `INSERT INTO games(name, source, exe_path, args, work_dir, install_dir, steam_appid, steam_owner, playnite_id, added_at)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(g.name, g.source, g.exePath ?? null, g.args ?? null, g.workDir ?? null, g.installDir ?? null,
      g.steamAppId ?? null, g.steamOwner ?? null, g.playniteId ?? null, Date.now());
    return Number(res.lastInsertRowid);
  }

  /** Atualiza colunas pelo nome da coluna no banco. */
  patchRaw(id: number, cols: Record<string, string | number | null>) {
    const keys = Object.keys(cols);
    if (!keys.length) return;
    const set = keys.map((k) => `${k} = ?`).join(', ');
    this.sql.prepare(`UPDATE games SET ${set} WHERE id = ?`).run(...keys.map((k) => cols[k]), id);
  }

  deleteGame(id: number) {
    const r = this.rawGame(id);
    if (r?.install_dir) this.sql.prepare('INSERT OR IGNORE INTO ignored_paths(path) VALUES(lower(?))').run(String(r.install_dir));
    if (r?.steam_appid != null) this.sql.prepare('INSERT OR IGNORE INTO ignored_paths(path) VALUES(?)').run(`steam:${r.steam_appid}`);
    this.sql.prepare('DELETE FROM games WHERE id = ?').run(id);
  }

  isIgnored(key: string): boolean {
    return !!this.sql.prepare('SELECT 1 FROM ignored_paths WHERE path = lower(?)').get(key);
  }

  // ---------- dados importados ----------
  /** Junta com o que já havia: maior tempo, data mais recente, favorito/zerado se qualquer fonte disser. */
  mergeImported(d: ImportedData) {
    this.sql.prepare(
      `INSERT INTO imported(key, seconds, last_played, favorite, completed, cover_file) VALUES(?, ?, ?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET
         seconds = MAX(seconds, excluded.seconds),
         last_played = MAX(COALESCE(last_played, 0), COALESCE(excluded.last_played, 0)),
         favorite = MAX(favorite, excluded.favorite),
         completed = MAX(completed, excluded.completed),
         cover_file = COALESCE(cover_file, excluded.cover_file)`,
    ).run(d.key.toLowerCase(), d.seconds, d.lastPlayed, d.favorite ? 1 : 0, d.completed ? 1 : 0, d.coverFile);
  }

  getImported(key: string): ImportedData | null {
    const r = this.sql.prepare('SELECT * FROM imported WHERE key = ?').get(key.toLowerCase()) as Row | undefined;
    if (!r) return null;
    return {
      key: String(r.key), seconds: Number(r.seconds), lastPlayed: r.last_played ? Number(r.last_played) : null,
      favorite: !!r.favorite, completed: !!r.completed, coverFile: (r.cover_file as string) ?? null,
    };
  }

  sessionsTotalMs(gameId: number): number {
    return Number((this.sql.prepare('SELECT COALESCE(SUM(end - start), 0) AS t FROM sessions WHERE game_id = ?').get(gameId) as Row).t);
  }

  // ---------- sessões ----------
  /** Começa (ou emenda na anterior, se ela terminou há pouco) uma sessão. Retorna o id. */
  beginSession(gameId: number, now: number, source: Session['source']): number {
    const last = this.sql.prepare('SELECT id, end FROM sessions WHERE game_id = ? ORDER BY end DESC LIMIT 1').get(gameId) as Row | undefined;
    if (last && now - Number(last.end) < SESSION_MERGE_GAP) {
      this.sql.prepare('UPDATE sessions SET end = MAX(end, ?) WHERE id = ?').run(now, Number(last.id));
      return Number(last.id);
    }
    return Number(this.sql.prepare('INSERT INTO sessions(game_id, start, end, source) VALUES(?, ?, ?, ?)').run(gameId, now, now, source).lastInsertRowid);
  }

  touchSession(sessionId: number, now: number) {
    this.sql.prepare('UPDATE sessions SET end = MAX(end, ?) WHERE id = ?').run(now, sessionId);
  }

  /** Apaga sessões de menos de `minMs` (aberturas por engano). */
  dropShortSession(sessionId: number, minMs: number) {
    this.sql.prepare('DELETE FROM sessions WHERE id = ? AND end - start < ?').run(sessionId, minMs);
  }

  sessions(gameId: number): Session[] {
    return (this.sql.prepare('SELECT * FROM sessions WHERE game_id = ? ORDER BY start DESC').all(gameId) as Row[]).map((r) => ({
      id: Number(r.id), gameId: Number(r.game_id), start: Number(r.start), end: Number(r.end), source: r.source as Session['source'],
    }));
  }

  daily(gameId: number, days: number, now = Date.now()): DailyPlaytime[] {
    const from = new Date(now);
    from.setHours(0, 0, 0, 0);
    from.setDate(from.getDate() - (days - 1));
    const out = new Map<string, number>();
    for (let i = 0; i < days; i++) {
      const d = new Date(from);
      d.setDate(from.getDate() + i);
      out.set(dayKey(d), 0);
    }
    for (const s of this.sessions(gameId)) {
      if (s.end < from.getTime()) continue;
      // divide sessões que passam da meia-noite
      let cur = Math.max(s.start, from.getTime());
      while (cur < s.end) {
        const midnight = new Date(cur);
        midnight.setHours(24, 0, 0, 0);
        const until = Math.min(s.end, midnight.getTime());
        const k = dayKey(new Date(cur));
        if (out.has(k)) out.set(k, out.get(k)! + (until - cur) / 1000);
        cur = until;
      }
    }
    return [...out].map(([day, seconds]) => ({ day, seconds: Math.round(seconds) }));
  }
}

export function dayKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
