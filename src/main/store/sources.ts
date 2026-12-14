// Fontes no formato do Hydra: { name, downloads: [{ title, uris[], uploadDate, fileSize }] }.
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoreGroup, StoreOption, StoreSource } from '@shared/types';
import type { Db } from '../db';
import { cleanGameName, normalizeName } from '../library/names';
import { readLevelDb } from './leveldb';

/**
 * Copia um banco LevelDB mesmo com o programa dono aberto: o arquivo LOCK fica travado por ele (e não tem dados),
 * então é pulado; os outros arquivos podem ser lidos normalmente.
 */
export function copiaBancoAberto(origem: string, destino: string) {
  for (const nome of readdirSync(origem)) {
    if (nome === 'LOCK') continue;
    try { copyFileSync(join(origem, nome), join(destino, nome)); } catch { /* arquivo de passagem travado: o resto basta */ }
  }
}

/** API pública que o próprio Hydra usa para buscar as opções de download das fontes. */
export const HYDRA_API = 'https://hydra-api-us-east-1.losbroxas.org';

export interface HydraDownload { title: string; uris: string[]; uploadDate?: string; fileSize?: string }
export interface HydraSource { name: string; downloads: HydraDownload[] }

export function parseHydraSource(text: string): HydraSource {
  const j = JSON.parse(text);
  if (!j || typeof j !== 'object' || !Array.isArray(j.downloads)) throw new Error('não está no formato de fonte do Hydra');
  const downloads = (j.downloads as any[])
    .filter((d) => d && typeof d.title === 'string' && Array.isArray(d.uris) && d.uris.length)
    .map((d) => ({ title: d.title, uris: d.uris.filter((u: unknown) => typeof u === 'string'), uploadDate: d.uploadDate, fileSize: d.fileSize }));
  return { name: typeof j.name === 'string' ? j.name : 'Fonte sem nome', downloads };
}

/** Chave de agrupamento: o nome do jogo sem versão, edição, "Free Download" etc. */
export function groupKey(title: string): string {
  const t = title
    .replace(/\bfree download\b/gi, ' ')
    .replace(/\b(update|hotfix|patch)\b.*$/i, ' ')
    .replace(/\+\s*\d*\s*(dlcs?|bonus(es)?|ost)\b.*$/i, ' ')
    .replace(/[,–—]\s*.*$/, ' ');
  return normalizeName(cleanGameName(t));
}

export function sizeToBytes(s?: string): number | null {
  if (!s) return null;
  const m = s.replace(',', '.').match(/([\d.]+)\s*(kb|mb|gb|tb)/i);
  if (!m) return null;
  const mult = { kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }[m[2].toLowerCase() as 'kb'];
  return Math.round(parseFloat(m[1]) * mult);
}

function httpErrorText(status: number): string {
  if (status === 451) return 'bloqueada na sua região (HTTP 451)';
  if (status === 404) return 'não existe mais (HTTP 404)';
  if (status === 403) return 'acesso negado (HTTP 403)';
  if (status >= 500) return `site fora do ar (HTTP ${status})`;
  return `HTTP ${status}`;
}

export class StoreSources {
  constructor(private db: Db) {}

  list(): StoreSource[] {
    return (this.db.sql.prepare('SELECT * FROM store_sources ORDER BY name COLLATE NOCASE').all() as any[]).map((r) => ({
      id: Number(r.id), name: String(r.name), url: String(r.url), enabled: !!r.enabled,
      lastFetch: r.last_fetch ? Number(r.last_fetch) : null, lastError: r.last_error ?? null, itemCount: Number(r.item_count ?? 0),
      viaHydra: !!r.hydra_id,
    }));
  }

  add(url: string, name = '', hydraId: string | null = null): number {
    const u = new URL(url.trim()); // valida
    const ex = this.db.sql.prepare('SELECT id FROM store_sources WHERE url = ? OR (hydra_id IS NOT NULL AND hydra_id = ?)').get(u.toString(), hydraId) as any;
    if (ex) {
      if (hydraId) this.db.sql.prepare('UPDATE store_sources SET hydra_id = ? WHERE id = ?').run(hydraId, Number(ex.id));
      return Number(ex.id);
    }
    return Number(this.db.sql.prepare('INSERT INTO store_sources(name, url, enabled, item_count, hydra_id) VALUES(?, ?, 1, 0, ?)').run(name || u.hostname, u.toString(), hydraId).lastInsertRowid);
  }

  hydraIds(): string[] {
    return (this.db.sql.prepare('SELECT hydra_id FROM store_sources WHERE enabled = 1 AND hydra_id IS NOT NULL').all() as any[]).map((r) => String(r.hydra_id));
  }

  /** Status e contagem das fontes do Hydra, pela API dele (as URLs das fontes mudam de endereço). */
  async syncHydra(): Promise<void> {
    const rows = this.db.sql.prepare('SELECT id, hydra_id FROM store_sources WHERE hydra_id IS NOT NULL').all() as any[];
    if (!rows.length) return;
    // índice local antigo dessas fontes (da v0.4.0) não é mais usado: as opções vêm da API
    this.db.sql.prepare('DELETE FROM store_items WHERE source_id IN (SELECT id FROM store_sources WHERE hydra_id IS NOT NULL)').run();
    try {
      const r = await fetch(`${this.hydraApi()}/download-sources/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: rows.map((x) => x.hydra_id) }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!r.ok) throw new Error(httpErrorText(r.status));
      const list = (await r.json()) as { id: string; name: string; url: string; downloadCount: number; status: string }[];
      for (const row of rows) {
        const s = list.find((x) => x.id === row.hydra_id);
        if (!s) {
          this.db.sql.prepare('UPDATE store_sources SET last_error = ?, last_fetch = ? WHERE id = ?').run('a API do Hydra não conhece mais esta fonte', Date.now(), row.id);
          continue;
        }
        const err = s.status === 'MATCHED' ? null : s.status === 'DEAD' ? 'fonte desativada no próprio Hydra (morta)' : `status no Hydra: ${s.status}`;
        this.db.sql.prepare('UPDATE store_sources SET name = ?, url = ?, item_count = ?, last_error = ?, last_fetch = ? WHERE id = ?')
          .run(s.name, s.url, s.downloadCount ?? 0, err, Date.now(), row.id);
      }
    } catch (e: any) {
      const msg = `API do Hydra fora do ar: ${e?.message ?? e}`;
      this.db.sql.prepare('UPDATE store_sources SET last_error = ?, last_fetch = ? WHERE hydra_id IS NOT NULL').run(msg, Date.now());
    }
  }

  /** Opções de download de um jogo da Steam nas fontes do Hydra (o mesmo pedido que o Hydra faz). */
  async hydraOptions(appId: number): Promise<StoreOption[]> {
    const ids = this.hydraIds();
    if (!ids.length) return [];
    const p = new URLSearchParams({ take: '100', skip: '0' });
    for (const id of ids) p.append('downloadSourceIds[]', id);
    const r = await fetch(`${this.hydraApi()}/games/steam/${appId}/download-sources?${p}`, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error(`API do Hydra: ${httpErrorText(r.status)}`);
    const list = (await r.json()) as any[];
    return list.map((o) => {
      const uris: string[] = Array.isArray(o.uris) && o.uris.length ? o.uris
        : Array.isArray(o.uriGroups) ? o.uriGroups.flatMap((g: any) => (Array.isArray(g) ? g : Array.isArray(g?.uris) ? g.uris : [])).filter((u: unknown) => typeof u === 'string') : [];
      return {
        id: `h:${o.id}`, title: String(o.title), source: String(o.downloadSourceName ?? 'Hydra'), uris,
        uploadDate: o.uploadDate ?? null, fileSize: o.fileSize ?? null, sizeBytes: sizeToBytes(o.fileSize),
        password: o.filePassword ?? null,
      };
    }).filter((o) => o.uris.length);
  }

  hydraApi(): string { return this.db.getSetting<string>('hydraApi', HYDRA_API); }

  remove(id: number) {
    this.db.sql.prepare('DELETE FROM store_items WHERE source_id = ?').run(id);
    this.db.sql.prepare('DELETE FROM store_sources WHERE id = ?').run(id);
  }

  setEnabled(id: number, enabled: boolean) {
    this.db.sql.prepare('UPDATE store_sources SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  }

  /** Importa a lista de fontes do Hydra (lê uma cópia do banco dele). */
  importFromHydra(hydraDbDir = join(process.env.APPDATA ?? '', 'hydralauncher', 'hydra-db')): number {
    if (!existsSync(hydraDbDir)) throw new Error('Banco do Hydra não encontrado');
    const tmp = mkdtempSync(join(tmpdir(), 'niwgl-hydra-'));
    try {
      copiaBancoAberto(hydraDbDir, tmp);
      let n = 0;
      for (const [k, v] of readLevelDb(tmp)) {
        if (!k.startsWith('!downloadSources!')) continue;
        try {
          const s = JSON.parse(v.toString('utf8'));
          if (typeof s.url === 'string' && /^https?:\/\//.test(s.url)) { this.add(s.url, s.name, typeof s.id === 'string' ? s.id : k.split('!')[2] || null); n++; }
        } catch { /* valor estranho: ignora */ }
      }
      return n;
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  saveItems(id: number, src: HydraSource) {
    const ins = this.db.sql.prepare('INSERT INTO store_items(source_id, title, grp, uris, upload_date, file_size, size_bytes) VALUES(?, ?, ?, ?, ?, ?, ?)');
    this.db.sql.exec('BEGIN');
    try {
      this.db.sql.prepare('DELETE FROM store_items WHERE source_id = ?').run(id);
      for (const d of src.downloads) {
        ins.run(id, d.title, groupKey(d.title), JSON.stringify(d.uris), d.uploadDate ?? null, d.fileSize ?? null, sizeToBytes(d.fileSize));
      }
      this.db.sql.prepare('UPDATE store_sources SET item_count = ?, last_fetch = ?, last_error = NULL WHERE id = ?').run(src.downloads.length, Date.now(), id);
      this.db.sql.exec('COMMIT');
    } catch (e) {
      this.db.sql.exec('ROLLBACK');
      throw e;
    }
  }

  async refresh(id: number): Promise<void> {
    const s = this.db.sql.prepare('SELECT * FROM store_sources WHERE id = ?').get(id) as any;
    if (!s) return;
    // fontes do Hydra são consultadas pela API dele, jogo a jogo (ver hydraOptions)
    if (s.hydra_id) return;
    try {
      const r = await fetch(s.url, { signal: AbortSignal.timeout(90_000), headers: { 'User-Agent': 'NiwGameLauncher' } });
      if (!r.ok) throw new Error(httpErrorText(r.status));
      const src = parseHydraSource(await r.text());
      if (s.name === new URL(s.url).hostname && src.name) this.db.sql.prepare('UPDATE store_sources SET name = ? WHERE id = ?').run(src.name, id);
      this.saveItems(id, src);
    } catch (e: any) {
      const code = e?.cause?.code;
      const msg = code === 'ENOTFOUND' ? 'domínio não encontrado (fora do ar ou bloqueado)'
        : e?.name === 'TimeoutError' ? 'demorou demais para responder'
        : code ? `não consegui conectar (${code})`
        : String(e?.message ?? e).replace(/^fetch failed$/, 'não consegui conectar');
      this.db.sql.prepare('UPDATE store_sources SET last_error = ?, last_fetch = ? WHERE id = ?').run(msg, Date.now(), id);
    }
  }

  async refreshAll(onProgress?: () => void) {
    await this.syncHydra();
    onProgress?.();
    for (const s of this.list().filter((x) => x.enabled && !x.viaHydra)) {
      await this.refresh(s.id);
      onProgress?.();
    }
  }

  search(query: string, limit = 40): StoreGroup[] {
    const words = normalizeName(query).split(' ').filter(Boolean);
    if (!words.length) return [];
    // cada palavra tem que começar uma palavra do nome ("hades" não acha "shades")
    const where = words.map(() => '(i.grp LIKE ? OR i.grp LIKE ?)').join(' AND ');
    const rows = this.db.sql.prepare(
      `SELECT i.*, s.name AS source_name FROM store_items i JOIN store_sources s ON s.id = i.source_id
        WHERE s.enabled = 1 AND ${where} LIMIT 600`,
    ).all(...words.flatMap((w) => [`${w}%`, `% ${w}%`])) as any[];
    const groups = new Map<string, StoreGroup>();
    for (const r of rows) {
      const g: StoreGroup = groups.get(r.grp) ?? { key: r.grp, name: cleanGameName(String(r.title).replace(/\bfree download\b/gi, '')), options: [] };
      g.options.push({ id: `l:${r.id}`, title: String(r.title), source: String(r.source_name), uris: JSON.parse(r.uris), uploadDate: r.upload_date ?? null, fileSize: r.file_size ?? null, sizeBytes: r.size_bytes == null ? null : Number(r.size_bytes) });
      groups.set(r.grp, g);
    }
    const q = normalizeName(query);
    return [...groups.values()]
      .map((g) => ({ ...g, options: g.options.sort((a, b) => (Date.parse(b.uploadDate ?? '') || 0) - (Date.parse(a.uploadDate ?? '') || 0)) }))
      // nome exato primeiro, depois os que começam com a busca, depois o resto
      .sort((a, b) => Number(b.key === q) - Number(a.key === q) || Number(b.key.startsWith(q)) - Number(a.key.startsWith(q)) || a.key.length - b.key.length)
      .slice(0, limit);
  }

  itemById(id: number): { title: string; uris: string[]; source: string } | null {
    const r = this.db.sql.prepare('SELECT i.*, s.name AS source_name FROM store_items i JOIN store_sources s ON s.id = i.source_id WHERE i.id = ?').get(id) as any;
    return r ? { title: String(r.title), uris: JSON.parse(r.uris), source: String(r.source_name) } : null;
  }
}
