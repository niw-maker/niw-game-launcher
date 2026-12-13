// Importação só de leitura: Playnite (cópia do games.db via LiteDB) e horas da Steam (localconfig.vdf).
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ImportResult } from '@shared/types';
import type { Db } from '../db';
import { importedKeyForDir, importedKeyForPlaynite, importedKeyForSteam, importedKeyForSteamAccount, type LibraryService } from '../library/service';
import { readAllPlaytime } from '../steam/steamLibrary';

const run = promisify(execFile);

export const DEFAULT_PLAYNITE = 'C:\\Users\\Lucas\\Documents\\meu launcher jogos\\Playnite';

export interface PlayniteGame {
  id: string;
  name: string | null;
  gameId: string | null;
  source: string | null;
  installDirectory: string | null;
  isInstalled: boolean;
  playtime: number; // segundos
  favorite: boolean;
  hidden: boolean;
  completionStatus: string | null;
  categories?: string[];
  tags?: string[];
  lastActivity: string | null;
  coverImage: string | null;
  action: { type: number; path: string | null; arguments: string | null; workingDir: string | null } | null;
}

// status, categoria ou tag que querem dizer "zerado" (o Lucas usa a tag "zerado")
const COMPLETED = /^(completed|beaten|conclu[ií]dos?|zerados?|finished|terminados?|finalizados?|completos?)$/i;

export function isCompletedInPlaynite(g: Pick<PlayniteGame, 'completionStatus' | 'categories' | 'tags'>): boolean {
  return [g.completionStatus ?? '', ...(g.categories ?? []), ...(g.tags ?? [])].some((x) => COMPLETED.test(x.trim()));
}

export function isSteamSource(source: string | null): boolean {
  return !!source && /^steam/i.test(source);
}

/** Resolve {InstallDir} das ações do Playnite. */
export function resolvePlayniteAction(g: PlayniteGame): { exe: string | null; args: string | null; workDir: string | null } {
  if (!g.action?.path) return { exe: null, args: null, workDir: null };
  const sub = (s: string | null) => (s ? s.replace(/\{InstallDir\}/gi, g.installDirectory ?? '') : null);
  return { exe: sub(g.action.path), args: sub(g.action.arguments), workDir: sub(g.action.workingDir) };
}

export async function readPlaynite(playniteDir: string, scriptPath: string): Promise<{ games: PlayniteGame[]; fromBackup: string | false }> {
  const out = join(tmpdir(), `niwgl-playnite-${Date.now()}.json`);
  try {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-PlayniteDir', playniteDir, '-OutFile', out], { windowsHide: true, timeout: 120_000 });
    const j = JSON.parse(readFileSync(out, 'utf8').replace(/^\uFEFF/, ''));
    // formato antigo (s\u00F3 a lista) ou novo ({ fromBackup, games })
    return Array.isArray(j) ? { games: j, fromBackup: false } : { games: j.games ?? [], fromBackup: j.fromBackup ?? false };
  } finally {
    rmSync(out, { force: true });
  }
}

export async function importPlaynite(db: Db, lib: LibraryService, playniteDir: string, scriptPath: string): Promise<ImportResult> {
  const res: ImportResult = { added: 0, updated: 0, skipped: 0, messages: [] };
  if (!existsSync(join(playniteDir, 'library', 'games.db'))) {
    res.messages.push(`Biblioteca do Playnite não encontrada em ${playniteDir}`);
    return res;
  }
  const { games, fromBackup } = await readPlaynite(playniteDir, scriptPath);
  if (fromBackup) res.messages.push(`Playnite aberto: li o backup automático dele (${fromBackup})`);
  for (const g of games) {
    if (!g.name) continue;
    const lastPlayed = g.lastActivity ? Date.parse(g.lastActivity) : null;
    const coverFile = g.coverImage && !/^https?:/i.test(g.coverImage) ? join(playniteDir, 'library', 'files', g.coverImage) : null;
    const data = { seconds: g.playtime, lastPlayed, favorite: g.favorite, completed: isCompletedInPlaynite(g), coverFile: coverFile && existsSync(coverFile) ? coverFile : null };

    if (isSteamSource(g.source) && g.gameId && /^\d+$/.test(g.gameId)) {
      const appId = Number(g.gameId);
      const key = importedKeyForSteam(appId);
      db.mergeImported({ key, ...data });
      // jogos que a conta principal tem (ou recebe por compartilhamento familiar), instalados ou não
      db.sql.prepare('INSERT INTO steam_owned(appid, name, family, playnite_id, updated) VALUES(?, ?, ?, ?, ?) ON CONFLICT(appid) DO UPDATE SET name = excluded.name, family = excluded.family, playnite_id = excluded.playnite_id, updated = excluded.updated')
        .run(appId, g.name, /family/i.test(g.source ?? '') ? 1 : 0, g.id, Date.now());
      db.sql.prepare("INSERT OR IGNORE INTO account_games(steam_id, appid, name, origin, updated) VALUES(?, ?, ?, 'playnite', ?)")
        .run(lib.mainSteamAccount() ?? 'principal', appId, g.name, Date.now());
      const row = db.findBySteamApp(appId);
      if (row) {
        // jogo de outra conta que o Playnite abria por um .bat do TcNo: guarda como atalho até a v0.2
        const act = resolvePlayniteAction(g);
        if (act.exe && /\.bat$/i.test(act.exe) && !row.exe_path && existsSync(act.exe)) db.patchRaw(Number(row.id), { exe_path: act.exe });
        lib.applyImported(Number(row.id), key);
        res.updated++;
      } else if (data.completed || data.favorite) {
        // zerado ou favorito que não está instalado: entra na biblioteca como "não instalado"
        // (quando for instalado, a sincronização com a Steam encontra pelo appid e tira a marca)
        if (!db.isIgnored(`steam:${appId}`)) {
          const id = db.insertGame({ name: g.name, source: 'steam', steamAppId: appId });
          db.patchRaw(id, { missing: 1, metadata_appid: appId });
          lib.applyImported(id, key);
          res.added++;
        }
      } else res.skipped++;
      continue;
    }

    // jogos de fora da Steam (repacks etc.)
    const act = resolvePlayniteAction(g);
    const installDir = g.installDirectory || (act.exe ? dirname(act.exe) : null);
    if (!installDir) { res.skipped++; continue; }
    const key = importedKeyForDir(installDir);
    db.mergeImported({ key, ...data });
    db.mergeImported({ key: importedKeyForPlaynite(g.id), ...data });
    let row = db.findByPlayniteId(g.id) ?? db.findByInstallDir(installDir);
    if (!row) {
      // a pasta vigiada pode já ter criado o jogo na pasta-mãe (ex.: jogoshydra\Jogo [DODI]\Jogo)
      row = db.rawGames().find((r) => r.install_dir && installDir.toLowerCase().startsWith(String(r.install_dir).toLowerCase() + '\\'));
    }
    if (row) {
      db.patchRaw(Number(row.id), { playnite_id: g.id });
      lib.applyImported(Number(row.id), key);
      res.updated++;
      continue;
    }
    const installed = existsSync(installDir) && (!act.exe || existsSync(act.exe));
    if (!installed && g.playtime <= 0) { res.skipped++; continue; } // nunca jogado e não instalado: não traz
    if (g.source && /^epic$/i.test(g.source)) { res.skipped++; continue; }
    const id = db.insertGame({ name: g.name, source: 'playnite', exePath: act.exe, args: act.args, workDir: act.workDir || installDir, installDir, playniteId: g.id });
    if (!installed) db.patchRaw(id, { missing: 1 });
    if (g.hidden) db.patchRaw(id, { hidden: 1 });
    lib.applyImported(id, key);
    res.added++;
  }
  res.messages.push(`Playnite: ${games.length} jogos lidos`);
  lib.emit('changed');
  void lib.fetchMissingMetadata();
  return res;
}

/**
 * Horas registradas pela Steam, guardadas por conta. Na conta das horas só entra a conta principal
 * (ver LibraryService.recomputeImported): contas compradas trazem as horas do dono anterior.
 */
export function importSteamPlaytime(db: Db, lib: LibraryService): ImportResult {
  const res: ImportResult = { added: 0, updated: 0, skipped: 0, messages: [] };
  const steam = lib.steamPath();
  if (!steam) { res.messages.push('Steam não encontrada'); return res; }
  const byAccount = readAllPlaytime(steam);
  for (const [account, list] of byAccount) {
    for (const p of list) {
      db.mergeImported({ key: importedKeyForSteamAccount(account, p.appId), seconds: p.minutes * 60, lastPlayed: p.lastPlayed, favorite: false, completed: false, coverFile: null });
    }
  }
  lib.recomputeAll();
  const main = lib.mainSteamAccount();
  res.updated = main ? (byAccount.get(main)?.length ?? 0) : 0;
  res.messages.push(main ? `Steam: horas da conta principal aplicadas` : 'Steam: escolha a conta principal em Contas Steam para usar as horas dela');
  return res;
}
