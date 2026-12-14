// Lê as bibliotecas da Steam: pastas (libraryfolders.vdf), jogos instalados (appmanifest_*.acf)
// e horas jogadas por conta (userdata/<conta>/config/localconfig.vdf).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseVdf, steamId64ToAccountId, vobj, vstr } from './vdf';

export interface SteamApp {
  appId: number;
  name: string;
  installDir: string;
  libraryPath: string;
  lastOwner: string | null;
}

/** Ferramentas e runtimes que não são jogos. */
const NOT_GAMES = new Set([
  228980, 1070560, 1391110, 1628350, 1493710, 1826330, 2180100, 2805730, 3658110, 961940, 1161040, 1245040, 1420170,
  1580130, 1887720, 2348590,
]);

export function readRegistryValue(key: string, name: string): string | null {
  try {
    const out = execFileSync('reg', ['query', key, '/v', name], { encoding: 'utf8', windowsHide: true });
    const m = out.match(new RegExp(`${name}\\s+REG_\\w+\\s+(.*)`));
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
}

/** Steam principal do usuário (a que está no registro). */
export function detectSteamPath(): string | null {
  const p = readRegistryValue('HKCU\\Software\\Valve\\Steam', 'SteamPath');
  if (p && existsSync(join(p, 'steam.exe'))) return p.replace(/\//g, '\\');
  for (const c of ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam']) {
    if (existsSync(join(c, 'steam.exe'))) return c;
  }
  return null;
}

export function readLibraryFolders(steamPath: string): string[] {
  const file = join(steamPath, 'steamapps', 'libraryfolders.vdf');
  const result = new Set<string>([steamPath]);
  if (existsSync(file)) {
    const root = vobj(parseVdf(readFileSync(file, 'utf8')), 'libraryfolders') ?? {};
    for (const v of Object.values(root)) {
      if (typeof v === 'object') {
        const p = vstr(v, 'path');
        if (p) result.add(p);
      }
    }
  }
  return [...result].filter((p) => existsSync(join(p, 'steamapps')));
}

export function parseAppManifest(text: string, libraryPath: string): SteamApp | null {
  const st = vobj(parseVdf(text), 'AppState');
  if (!st) return null;
  const appId = Number(vstr(st, 'appid'));
  const name = vstr(st, 'name');
  const installDir = vstr(st, 'installdir');
  if (!appId || !name || !installDir) return null;
  const owner = vstr(st, 'LastOwner');
  return { appId, name, installDir, libraryPath, lastOwner: owner && owner !== '0' ? owner : null };
}

export function listSteamApps(steamPath: string): SteamApp[] {
  const apps = new Map<number, SteamApp>();
  for (const lib of readLibraryFolders(steamPath)) {
    const dir = join(lib, 'steamapps');
    let files: string[] = [];
    try { files = readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!/^appmanifest_\d+\.acf$/i.test(f)) continue;
      try {
        const app = parseAppManifest(readFileSync(join(dir, f), 'utf8'), lib);
        // manifesto que sobrou de um jogo apagado (a pasta não existe mais): não está instalado
        if (app && !NOT_GAMES.has(app.appId) && existsSync(steamAppInstallPath(app))) apps.set(app.appId, app);
      } catch { /* manifesto corrompido: ignora */ }
    }
  }
  return [...apps.values()];
}

export function steamAppInstallPath(app: SteamApp): string {
  return join(app.libraryPath, 'steamapps', 'common', app.installDir);
}

export interface SteamAccount {
  steamId64: string;
  accountName: string;
  personaName: string;
}

export function readLoginUsers(steamPath: string): SteamAccount[] {
  const file = join(steamPath, 'config', 'loginusers.vdf');
  if (!existsSync(file)) return [];
  const users = vobj(parseVdf(readFileSync(file, 'utf8')), 'users') ?? {};
  return Object.entries(users).flatMap(([id, v]) =>
    typeof v === 'object' ? [{ steamId64: id, accountName: (vstr(v, 'AccountName') ?? '').trim(), personaName: vstr(v, 'PersonaName') ?? '' }] : [],
  );
}

export interface SteamPlaytime {
  appId: number;
  minutes: number;
  lastPlayed: number | null; // ms
}

export function parseLocalConfigPlaytime(text: string): SteamPlaytime[] {
  const apps = vobj(parseVdf(text), 'UserLocalConfigStore', 'Software', 'Valve', 'Steam', 'apps') ?? {};
  const out: SteamPlaytime[] = [];
  for (const [id, v] of Object.entries(apps)) {
    if (typeof v !== 'object') continue;
    const minutes = Number(vstr(v, 'Playtime') ?? 0);
    const last = Number(vstr(v, 'LastPlayed') ?? 0);
    if (minutes > 0 || last > 0) out.push({ appId: Number(id), minutes, lastPlayed: last > 0 ? last * 1000 : null });
  }
  return out;
}

/** Horas de cada conta que já entrou nesta Steam. */
export function readAllPlaytime(steamPath: string): Map<string, SteamPlaytime[]> {
  const result = new Map<string, SteamPlaytime[]>();
  for (const acc of readLoginUsers(steamPath)) {
    const file = join(steamPath, 'userdata', steamId64ToAccountId(acc.steamId64), 'config', 'localconfig.vdf');
    if (!existsSync(file)) continue;
    try { result.set(acc.steamId64, parseLocalConfigPlaytime(readFileSync(file, 'utf8'))); } catch { /* ignora */ }
  }
  return result;
}
