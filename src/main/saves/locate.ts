// Descobre onde estão os saves de um jogo: manifesto do Ludusavi + pastas de emuladores de repack + caminhos manuais.
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import type { ManifestGame } from './manifest';

export interface SaveContext {
  /** Pasta de instalação do jogo (<base>). */
  installDir: string | null;
  /** Raízes da loja (<root>): a Steam principal e a Steam do launcher. */
  storeRoots: string[];
  steamAppId: number | null;
  env?: Partial<Record<'home' | 'appData' | 'localAppData' | 'documents' | 'public' | 'programData' | 'winDir', string>>;
}

export interface SaveFile {
  path: string;
  /** De onde ler o conteúdo, quando não é o próprio caminho (ex.: backup do Ludusavi). */
  source?: string;
  size: number;
  mtimeMs: number;
}

export interface SaveLocation {
  files: SaveFile[];
  /** Chaves do registro (HKCU\...) que guardam save. */
  registry: string[];
  /** Padrões que deram origem aos arquivos (para mostrar ao usuário). */
  patterns: string[];
}

function envDirs(ctx: SaveContext) {
  const home = ctx.env?.home ?? homedir();
  return {
    home,
    appData: ctx.env?.appData ?? process.env.APPDATA ?? join(home, 'AppData', 'Roaming'),
    localAppData: ctx.env?.localAppData ?? process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'),
    documents: ctx.env?.documents ?? join(home, 'Documents'),
    public: ctx.env?.public ?? process.env.PUBLIC ?? 'C:\\Users\\Public',
    programData: ctx.env?.programData ?? process.env.ProgramData ?? 'C:\\ProgramData',
    winDir: ctx.env?.winDir ?? process.env.WINDIR ?? 'C:\\Windows',
  };
}

/** Troca as variáveis do Ludusavi; retorna null se o caminho depende de algo que não temos. */
export function expandPlaceholders(p: string, ctx: SaveContext, storeRoot: string | null = ctx.storeRoots[0] ?? null): string | null {
  const e = envDirs(ctx);
  const map: Record<string, string | null> = {
    '<home>': e.home,
    '<winAppData>': e.appData,
    '<winLocalAppData>': e.localAppData,
    '<winLocalAppDataLow>': join(e.home, 'AppData', 'LocalLow'),
    '<winDocuments>': e.documents,
    '<winPublic>': e.public,
    '<winProgramData>': e.programData,
    '<winDir>': e.winDir,
    '<base>': ctx.installDir,
    '<root>': storeRoot,
    '<game>': ctx.installDir ? ctx.installDir.split(/[\\/]/).pop()! : null,
    '<storeUserId>': '*',
    '<osUserName>': e.home.split(/[\\/]/).pop()!,
    '<storeGameId>': ctx.steamAppId ? String(ctx.steamAppId) : null,
  };
  let out = p;
  for (const m of p.match(/<[a-zA-Z]+>/g) ?? []) {
    if (!(m in map)) return null; // <xdgData> etc.: não é Windows
    const v = map[m];
    if (v == null) return null;
    out = out.split(m).join(v.replace(/\\/g, '/'));
  }
  return out.replace(/\//g, '\\');
}

function globToRegex(seg: string): RegExp {
  const esc = seg.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}

/** Expande * e ** de um caminho do Windows. */
export function expandGlob(pattern: string, limit = 50): string[] {
  const parts = pattern.split(/[\\/]+/).filter(Boolean);
  if (!parts.length) return [];
  let current = [/^[a-z]:$/i.test(parts[0]) ? parts[0] + sep : parts[0]];
  for (const part of parts.slice(1)) {
    const next: string[] = [];
    for (const base of current) {
      if (part === '**') {
        next.push(base);
        const stack = [base];
        while (stack.length && next.length < limit * 20) {
          const d = stack.pop()!;
          let ents: import('node:fs').Dirent[] = [];
          try { ents = readdirSync(d, { withFileTypes: true }); } catch { continue; }
          for (const en of ents) if (en.isDirectory()) { const p = join(d, en.name); next.push(p); stack.push(p); }
        }
      } else if (/[*?]/.test(part)) {
        let ents: string[] = [];
        try { ents = readdirSync(base); } catch { continue; }
        const re = globToRegex(part);
        for (const en of ents) if (re.test(en)) next.push(join(base, en));
      } else {
        const p = join(base, part);
        if (existsSync(p)) next.push(p);
      }
    }
    current = next.slice(0, limit * 20);
    if (!current.length) break;
  }
  return current.slice(0, limit);
}

/** Lista arquivos de um caminho (arquivo ou pasta, recursivo). */
export function listFiles(path: string, out: SaveFile[] = [], max = 20_000): SaveFile[] {
  let st;
  try { st = statSync(path); } catch { return out; }
  if (st.isFile()) { out.push({ path, size: st.size, mtimeMs: Math.floor(st.mtimeMs) }); return out; }
  if (!st.isDirectory()) return out;
  let ents: import('node:fs').Dirent[] = [];
  try { ents = readdirSync(path, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    if (out.length >= max) break;
    listFiles(join(path, e.name), out, max);
  }
  return out;
}

/** Pastas onde os emuladores de Steam dos repacks guardam o save (por appid). */
export function emulatorSavePatterns(appId: number): string[] {
  const id = String(appId);
  return [
    `<winAppData>/Goldberg SteamEmu Saves/${id}`,
    `<winAppData>/GSE Saves/${id}`,
    `<winAppData>/Steam/CODEX/${id}`,
    `<winAppData>/EMPRESS/${id}`,
    `<winAppData>/OnlineFix/${id}`,
    `<winAppData>/SmartSteamEmu/${id}`,
    `<winAppData>/CreamAPI/${id}`,
    `<winPublic>/Documents/Steam/CODEX/${id}`,
    `<winPublic>/Documents/Steam/RUNE/${id}`,
    `<winPublic>/Documents/Steam/TENOKE/${id}`,
    `<winPublic>/Documents/OnlineFix/${id}`,
    `<winPublic>/Documents/EMPRESS/${id}`,
    `<winDocuments>/Steam/CODEX/${id}`,
    `<winLocalAppData>/SKIDROW/${id}`,
    `<winProgramData>/Steam/RLD!/${id}`,
  ];
}

/** Caminhos que nunca entram no backup (pastas de sistema inteiras por engano). */
function tooBroad(p: string, ctx: SaveContext): boolean {
  const e = envDirs(ctx);
  const n = p.toLowerCase().replace(/[\\/]+$/, '');
  return [e.home, e.appData, e.localAppData, e.documents, e.public, e.programData, e.winDir, join(e.home, 'AppData', 'LocalLow'), join(e.public, 'Documents')]
    .some((d) => d.toLowerCase().replace(/[\\/]+$/, '') === n) || /^[a-z]:$/i.test(n);
}

export function locateSaves(manifest: ManifestGame | null, ctx: SaveContext, manualPaths: string[] = []): SaveLocation {
  const patterns: string[] = [];
  const files = new Map<string, SaveFile>();
  const registry: string[] = [];
  const raw: string[] = [];
  if (manifest) {
    for (const f of manifest.files) raw.push(f.path);
    for (const r of manifest.registry) {
      const key = r.path.replace(/\//g, '\\').replace(/^HKEY_CURRENT_USER\\/i, 'HKCU\\');
      if (/^HKCU\\/i.test(key)) registry.push(key);
    }
  }
  if (ctx.steamAppId) raw.push(...emulatorSavePatterns(ctx.steamAppId));
  const roots = ctx.storeRoots.length ? ctx.storeRoots : [null];
  const expandedAll = new Set<string>();
  for (const r of raw) {
    for (const root of r.includes('<root>') ? roots : [roots[0]]) {
      const e = expandPlaceholders(r, ctx, root);
      if (e) expandedAll.add(e);
    }
  }
  for (const expanded of expandedAll) {
    for (const p of expandGlob(expanded)) {
      if (tooBroad(p, ctx)) continue;
      if (ctx.installDir && p.toLowerCase().replace(/[\\/]+$/, '') === ctx.installDir.toLowerCase().replace(/[\\/]+$/, '')) continue;
      const before = files.size;
      for (const f of listFiles(p)) files.set(f.path.toLowerCase(), f);
      if (files.size > before) patterns.push(p);
    }
  }
  for (const m of manualPaths) {
    const before = files.size;
    for (const f of listFiles(m)) files.set(f.path.toLowerCase(), f);
    if (files.size > before) patterns.push(m);
  }
  return { files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)), registry, patterns };
}
