// Manifesto aberto de saves do projeto Ludusavi (só dados: onde cada jogo guarda o save).
// O YAML tem ~18 MB e formato fixo; um leitor próprio por indentação é rápido e dispensa biblioteca.
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { normalizeName } from '../library/names';

export const MANIFEST_URL = 'https://raw.githubusercontent.com/mtkennerly/ludusavi-manifest/master/data/manifest.yaml';

export interface WhenClause { os?: string; store?: string; bit?: string }
export interface ManifestPath { path: string; tags: string[]; when: WhenClause[] }
export interface ManifestGame {
  name: string;
  steamId: number | null;
  steamExtra: number[];
  installDirs: string[];
  files: ManifestPath[];
  registry: ManifestPath[];
}

function unquote(s: string): string {
  s = s.trim();
  if (s.startsWith('"')) {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  if (s.startsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  return s;
}

/** Separa "chave: valor" respeitando chaves entre aspas. */
function splitKey(content: string): { key: string; rest: string } | null {
  if (content.startsWith('"') || content.startsWith("'")) {
    const q = content[0];
    let i = 1;
    while (i < content.length) {
      if (q === '"' && content[i] === '\\') { i += 2; continue; }
      if (content[i] === q) {
        if (q === "'" && content[i + 1] === "'") { i += 2; continue; }
        break;
      }
      i++;
    }
    const after = content.slice(i + 1);
    if (!after.startsWith(':')) return null;
    return { key: unquote(content.slice(0, i + 1)), rest: after.slice(1).trim() };
  }
  const m = content.match(/^([^:]+?):(\s+.*|)$/);
  return m ? { key: m[1].trim(), rest: m[2].trim() } : null;
}

export function parseManifest(text: string): ManifestGame[] {
  const games: ManifestGame[] = [];
  let game: ManifestGame | null = null;
  let section = '';
  let sub = '';
  let entry: ManifestPath | null = null;
  let entryField = '';
  let when: WhenClause | null = null;

  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (!line.trim() || line.startsWith('---')) continue;
    const indent = line.length - line.trimStart().length;
    const content = line.trimStart();

    if (indent === 0) {
      const kv = splitKey(content);
      if (!kv) continue;
      game = { name: kv.key, steamId: null, steamExtra: [], installDirs: [], files: [], registry: [] };
      games.push(game);
      section = ''; sub = ''; entry = null;
      continue;
    }
    if (!game) continue;
    if (indent === 2) {
      const kv = splitKey(content);
      section = kv?.key ?? '';
      sub = ''; entry = null;
      continue;
    }
    if (section === 'steam' && indent === 4) {
      const kv = splitKey(content);
      if (kv?.key === 'id') game.steamId = Number(kv.rest) || null;
      continue;
    }
    if (section === 'id') {
      if (indent === 4) { sub = splitKey(content)?.key ?? ''; continue; }
      if (sub === 'steamExtra' && content.startsWith('- ')) game.steamExtra.push(Number(content.slice(2)));
      continue;
    }
    if (section === 'installDir' && indent === 4) {
      const kv = splitKey(content);
      if (kv) game.installDirs.push(kv.key);
      continue;
    }
    if (section === 'files' || section === 'registry') {
      if (indent === 4) {
        const kv = splitKey(content);
        if (!kv) continue;
        entry = { path: kv.key, tags: [], when: [] };
        (section === 'files' ? game.files : game.registry).push(entry);
        entryField = '';
        continue;
      }
      if (!entry) continue;
      if (indent === 6) { entryField = splitKey(content)?.key ?? ''; when = null; continue; }
      if (entryField === 'tags' && content.startsWith('- ')) { entry.tags.push(unquote(content.slice(2))); continue; }
      if (entryField === 'when') {
        let c = content;
        if (c.startsWith('- ')) { when = {}; entry.when.push(when); c = c.slice(2); }
        const kv = splitKey(c);
        if (kv && when && (kv.key === 'os' || kv.key === 'store' || kv.key === 'bit')) when[kv.key] = unquote(kv.rest);
      }
    }
  }
  return games;
}

/** O caminho vale no Windows (e não é exclusivo de outra loja)? */
export function appliesToWindows(p: ManifestPath): boolean {
  if (!p.when.length) return true;
  return p.when.some((w) => (!w.os || w.os === 'windows') && (!w.store || ['steam', 'other'].includes(w.store)));
}

export interface ManifestIndex {
  bySteam: Map<number, ManifestGame>;
  byName: Map<string, ManifestGame>;
}

/** Guarda só o que interessa no Windows, para ler rápido nas próximas vezes. */
export function compactForWindows(games: ManifestGame[]): ManifestGame[] {
  const out: ManifestGame[] = [];
  for (const g of games) {
    const files = g.files.filter(appliesToWindows).filter((f) => !/^<(xdg|home>\/(Library|\.))/.test(f.path));
    const registry = g.registry.filter(appliesToWindows);
    if (!files.length && !registry.length) continue;
    out.push({ ...g, files, registry });
  }
  return out;
}

export function buildIndex(games: ManifestGame[]): ManifestIndex {
  const bySteam = new Map<number, ManifestGame>();
  const byName = new Map<string, ManifestGame>();
  for (const g of games) {
    if (g.steamId) bySteam.set(g.steamId, g);
    for (const id of g.steamExtra) if (!bySteam.has(id)) bySteam.set(id, g);
    const n = normalizeName(g.name);
    if (n && !byName.has(n)) byName.set(n, g);
  }
  return { bySteam, byName };
}

export class ManifestStore {
  private index: ManifestIndex | null = null;

  constructor(private cacheFile: string) {}

  /** Baixa de novo se o cache tiver mais de 7 dias (ou não existir). */
  async refresh(force = false): Promise<boolean> {
    if (!force && existsSync(this.cacheFile) && Date.now() - statSync(this.cacheFile).mtimeMs < 7 * 86400_000) return false;
    const r = await fetch(MANIFEST_URL, { signal: AbortSignal.timeout(120_000) });
    if (!r.ok) throw new Error(`Manifesto: HTTP ${r.status}`);
    const games = compactForWindows(parseManifest(await r.text()));
    writeFileSync(this.cacheFile, JSON.stringify(games));
    this.index = null;
    return true;
  }

  load(): ManifestIndex | null {
    if (this.index) return this.index;
    if (!existsSync(this.cacheFile)) return null;
    this.index = buildIndex(JSON.parse(readFileSync(this.cacheFile, 'utf8')));
    return this.index;
  }

  find(steamAppId: number | null, name: string): ManifestGame | null {
    const idx = this.load();
    if (!idx) return null;
    if (steamAppId && idx.bySteam.has(steamAppId)) return idx.bySteam.get(steamAppId)!;
    return idx.byName.get(normalizeName(name)) ?? null;
  }
}
