// Backups antigos do Ludusavi: lê a pasta de backup dele (só leitura) e transforma cada backup numa
// versão do sistema de saves do launcher (que pode ser restaurada e vai para a nuvem).
// Formato do Ludusavi: <pasta>/<jogo>/mapping.yaml + arquivos espelhados em drive-C/... + registry.reg.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Db, GameRow } from '../db';
import { nameSimilarity, normalizeName } from '../library/names';
import type { SaveFile } from './locate';
import type { SaveService } from './engine';

export interface LudusaviBackup {
  folder: string;
  name: string;
  when: number;
  files: SaveFile[];
  registry: string | null;
}

const unq = (s: string) => {
  s = s.trim();
  if (s.startsWith('"')) { try { return JSON.parse(s); } catch { return s.slice(1, -1); } }
  if (s.startsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  return s;
};

/** Lê o mapping.yaml (formato fixo gerado pelo Ludusavi) e devolve o backup completo mais recente. */
export function parseMapping(text: string, folder: string): LudusaviBackup | null {
  let name = '';
  const drives: Record<string, string> = {};
  const backups: { when: number; files: string[]; hasRegistry: boolean; full: boolean }[] = [];
  let section = '';
  let cur: (typeof backups)[number] | null = null;
  let inFiles = false;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.startsWith('---')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0) {
      const m = line.match(/^(\w+):\s*(.*)$/);
      if (!m) continue;
      section = m[1];
      if (section === 'name') name = unq(m[2]);
      continue;
    }
    if (section === 'drives' && indent === 2) {
      const m = line.match(/^([^:]+):\s*(.*)$/);
      if (m) drives[m[1].trim()] = unq(m[2]);
      continue;
    }
    if (section !== 'backups') continue;
    if (indent === 2 && line.startsWith('- ')) {
      // "." é o backup completo; os diferenciais têm outro nome e ficam de fora
      cur = { when: 0, files: [], hasRegistry: false, full: unq(line.slice(2).replace(/^name:\s*/, '')) === '.' };
      backups.push(cur);
      inFiles = false;
      continue;
    }
    if (!cur) continue;
    if (indent === 4) {
      inFiles = line === 'files:';
      const w = line.match(/^when:\s*(.*)$/);
      if (w) cur.when = Date.parse(unq(w[1])) || 0;
      continue;
    }
    if (inFiles && indent === 6 && line.endsWith(':')) cur.files.push(unq(line.slice(0, -1)));
    if (!inFiles && indent === 6 && /^hash:/.test(line)) cur.hasRegistry = true;
  }
  const best = backups.filter((b) => b.full).sort((a, b) => b.when - a.when)[0];
  if (!best) return null;
  // caminho original "C:/x/y" → arquivo espelhado "<pasta>/drive-C/x/y"
  const byLetter = Object.fromEntries(Object.entries(drives).map(([k, v]) => [v.replace(/[\\/:]+$/, '').toUpperCase(), k]));
  const files: SaveFile[] = [];
  for (const p of best.files) {
    const m = p.match(/^([A-Za-z]):[\\/](.*)$/);
    if (!m) continue;
    const dir = byLetter[m[1].toUpperCase()] ?? `drive-${m[1].toUpperCase()}`;
    const source = join(folder, dir, ...m[2].split('/'));
    if (!existsSync(source)) continue;
    const st = statSync(source);
    files.push({ path: p.replace(/\//g, '\\'), source, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
  }
  const regFile = join(folder, 'registry.reg');
  const registry = best.hasRegistry && existsSync(regFile) ? readFileSync(regFile, 'utf8') : null;
  return { folder, name: name || folder.split(/[\\/]/).pop()!, when: best.when, files, registry };
}

export function listLudusaviBackups(root: string): LudusaviBackup[] {
  if (!existsSync(root)) return [];
  const out: LudusaviBackup[] = [];
  for (const d of readdirSync(root, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const folder = join(root, d.name);
    const mapping = join(folder, 'mapping.yaml');
    if (!existsSync(mapping)) continue;
    try {
      const b = parseMapping(readFileSync(mapping, 'utf8'), folder);
      if (b && (b.files.length || b.registry)) out.push(b);
    } catch { /* mapping estranho: ignora */ }
  }
  return out;
}

/** Pasta da nuvem do Ludusavi no Drive (cloud.path do config.yaml); padrão ludusavi-backup. */
export function ludusaviCloudPath(): string {
  const conf = join(process.env.APPDATA ?? '', 'ludusavi', 'config.yaml');
  const m = existsSync(conf) ? readFileSync(conf, 'utf8').match(/^cloud:\s*\r?\n(?:\s+.*\r?\n)*?\s+path:\s*(.+)$/m) : null;
  return m ? unq(m[1]).trim() : 'ludusavi-backup';
}

/** Pasta de backup configurada no Ludusavi (só lê o config.yaml dele). */
export function ludusaviBackupPath(): string | null {
  const conf = join(process.env.APPDATA ?? '', 'ludusavi', 'config.yaml');
  if (!existsSync(conf)) return null;
  const m = readFileSync(conf, 'utf8').match(/^backup:\s*\r?\n\s+path:\s*(.+)$/m);
  return m ? unq(m[1]).replace(/\//g, '\\') : null;
}

/** Acha o jogo da biblioteca de um backup (nome do Ludusavi usa "_" no lugar de ":"). */
export function matchGame(b: LudusaviBackup, games: GameRow[]): GameRow | null {
  const n = normalizeName(b.name.replace(/_/g, ':'));
  let best: GameRow | null = null;
  let score = 0;
  for (const g of games) {
    const s = normalizeName(String(g.name)) === n ? 1 : nameSimilarity(b.name.replace(/_/g, ':'), String(g.name));
    // prefere o jogo instalado quando houver dois com o mesmo nome (ex.: repack e Steam)
    const bonus = g.missing ? 0 : 0.001;
    if (s + bonus > score) { score = s + bonus; best = g; }
  }
  return score >= 0.85 ? best : null;
}

export interface LudusaviImportResult {
  imported: string[];
  already: number;
  unmatched: string[];
  uploadErrors: string[];
  /** Resumo por jogo: onde a versão ficou guardada. */
  items: LudusaviItem[];
  /** Quando não havia nada para trazer (ex.: PC sem Ludusavi), o porquê. */
  note?: string;
}

export interface LudusaviItem { backup: string; game: string; status: 'nova' | 'já estava'; places: string[]; errors: string[] }

export type LudusaviProgress = (p: { index: number; total: number; game: string; step: string }) => void;

export async function importLudusavi(db: Db, saves: SaveService, root: string, onProgress: LudusaviProgress = () => undefined): Promise<LudusaviImportResult> {
  const res: LudusaviImportResult = { imported: [], already: 0, unmatched: [], uploadErrors: [], items: [] };
  const games = db.rawGames();
  const list = listLudusaviBackups(root);
  for (const [i, b] of list.entries()) {
    onProgress({ index: i + 1, total: list.length, game: b.name, step: 'guardando no PC' });
    let g = matchGame(b, games);
    if (!g) {
      // jogo que nem está mais na biblioteca: entra como "não instalado" para o save não se perder
      // (a pasta de saves é escolhida pelo nome + appid, então o jogo reinstalado depois usa a mesma)
      const id = db.insertGame({ name: b.name.replace(/_/g, ':'), source: 'playnite' });
      db.patchRaw(id, { missing: 1 });
      g = db.rawGame(id)!;
      games.push(g);
      res.unmatched.push(b.name);
    }
    const r = await saves.addExternalVersion(g, b.when || Date.now(), b.files, b.registry, '_ludusavi');
    if (r.created) res.imported.push(`${b.name} → ${g.name}`); else res.already++;
    // envia sempre: se uma importação anterior parou no meio, completa o que faltou na nuvem
    const remotes = saves.remotes.filter((x) => x.configured()).map((x) => x.label);
    onProgress({ index: i + 1, total: list.length, game: b.name, step: remotes.length ? `enviando para ${remotes.join(' e ')}` : 'pronto' });
    const errs = await saves.upload(g);
    res.uploadErrors.push(...errs);
    res.items.push({
      backup: b.name,
      game: String(g.name),
      status: r.created ? 'nova' : 'já estava',
      places: ['PC', ...remotes.filter((label) => !errs.some((e) => e.startsWith(label)))],
      errors: errs,
    });
  }
  return res;
}
