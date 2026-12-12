// Importação só de leitura: Playnite (cópia do games.db via LiteDB) e horas da Steam (localconfig.vdf).
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ImportResult } from '@shared/types';
import type { Db } from '../db';
import { importedKeyForDir, importedKeyForSteam, type LibraryService } from '../library/service';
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
  lastActivity: string | null;
  coverImage: string | null;
  action: { type: number; path: string | null; arguments: string | null; workingDir: string | null } | null;
}

const COMPLETED = /^(completed|beaten|conclu[ií]do|zerado|finished|terminado)$/i;

export function isSteamSource(source: string | null): boolean {
  return !!source && /^steam/i.test(source);
}

/** Resolve {InstallDir} das ações do Playnite. */
export function resolvePlayniteAction(g: PlayniteGame): { exe: string | null; args: string | null; workDir: string | null } {
  if (!g.action?.path) return { exe: null, args: null, workDir: null };
  const sub = (s: string | null) => (s ? s.replace(/\{InstallDir\}/gi, g.installDirectory ?? '') : null);
  return { exe: sub(g.action.path), args: sub(g.action.arguments), workDir: sub(g.action.workingDir) };
}

export async function readPlaynite(playniteDir: string, scriptPath: string): Promise<PlayniteGame[]> {
  const out = join(tmpdir(), `niwgl-playnite-${Date.now()}.json`);
  try {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-PlayniteDir', playniteDir, '-OutFile', out], { windowsHide: true, timeout: 120_000 });
    return JSON.parse(readFileSync(out, 'utf8').replace(/^\uFEFF/, '')) as PlayniteGame[];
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
  const games = await readPlaynite(playniteDir, scriptPath);
  for (const g of games) {
    if (!g.name) continue;
    const lastPlayed = g.lastActivity ? Date.parse(g.lastActivity) : null;
    const coverFile = g.coverImage && !/^https?:/i.test(g.coverImage) ? join(playniteDir, 'library', 'files', g.coverImage) : null;
    const data = { seconds: g.playtime, lastPlayed, favorite: g.favorite, completed: COMPLETED.test(g.completionStatus ?? ''), coverFile: coverFile && existsSync(coverFile) ? coverFile : null };

    if (isSteamSource(g.source) && g.gameId && /^\d+$/.test(g.gameId)) {
      const appId = Number(g.gameId);
      const key = importedKeyForSteam(appId);
      db.mergeImported({ key, ...data });
      const row = db.findBySteamApp(appId);
      if (row) {
        // jogo de outra conta que o Playnite abria por um .bat do TcNo: guarda como atalho até a v0.2
        const act = resolvePlayniteAction(g);
        if (act.exe && /\.bat$/i.test(act.exe) && !row.exe_path && existsSync(act.exe)) db.patchRaw(Number(row.id), { exe_path: act.exe });
        lib.applyImported(Number(row.id), key);
        res.updated++;
      } else res.skipped++;
      continue;
    }

    // jogos de fora da Steam (repacks etc.)
    const act = resolvePlayniteAction(g);
    const installDir = g.installDirectory || (act.exe ? dirname(act.exe) : null);
    if (!installDir) { res.skipped++; continue; }
    const key = importedKeyForDir(installDir);
    db.mergeImported({ key, ...data });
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

/** Horas registradas pela Steam em cada conta que já entrou nesta Steam (a maior entre as contas). */
export function importSteamPlaytime(db: Db, lib: LibraryService): ImportResult {
  const res: ImportResult = { added: 0, updated: 0, skipped: 0, messages: [] };
  const steam = lib.steamPath();
  if (!steam) { res.messages.push('Steam não encontrada'); return res; }
  const byAccount = readAllPlaytime(steam);
  const best = new Map<number, { minutes: number; last: number | null }>();
  for (const list of byAccount.values()) {
    for (const p of list) {
      const cur = best.get(p.appId);
      best.set(p.appId, { minutes: Math.max(cur?.minutes ?? 0, p.minutes), last: Math.max(cur?.last ?? 0, p.lastPlayed ?? 0) || null });
    }
  }
  for (const [appId, v] of best) {
    const key = importedKeyForSteam(appId);
    db.mergeImported({ key, seconds: v.minutes * 60, lastPlayed: v.last, favorite: false, completed: false, coverFile: null });
    const row = db.findBySteamApp(appId);
    if (row) { lib.applyImported(Number(row.id), key); res.updated++; }
  }
  res.messages.push(`Steam: ${byAccount.size} contas, ${best.size} jogos com horas`);
  lib.emit('changed');
  return res;
}
