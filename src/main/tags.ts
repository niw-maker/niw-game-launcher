// Tags: as fixas (favorito, zerado, não zerado, não instalado) e as criadas pelo usuário.
// Uma tag marca um "item": um jogo da biblioteca ('game:<id>') ou um jogo da Steam/loja ('app:<appid>').
// Marcar pelo appid faz a tag valer também quando o jogo for instalado depois.
import type { TagInfo } from '@shared/types';
import { TAG_FAVORITO, TAG_ZERADO, type Db } from './db';

export const gameKey = (id: number) => `game:${id}`;
export const appKey = (appId: number) => `app:${appId}`;

export class TagService {
  constructor(private db: Db) {}

  list(): TagInfo[] {
    return (this.db.sql.prepare('SELECT t.id, t.name, t.color, (SELECT COUNT(*) FROM item_tags i WHERE i.tag_id = t.id) AS n FROM tags t ORDER BY t.name COLLATE NOCASE').all() as any[])
      .map((r) => ({ id: Number(r.id), name: String(r.name), color: r.color ?? null, count: Number(r.n) }));
  }

  create(name: string, color: string | null = null): TagInfo[] {
    const n = name.trim();
    if (!n) throw new Error('Dê um nome para a tag');
    this.db.sql.prepare('INSERT OR IGNORE INTO tags(name, color) VALUES(?, ?)').run(n, color);
    return this.list();
  }

  remove(id: number): TagInfo[] {
    this.db.sql.prepare('DELETE FROM item_tags WHERE tag_id = ?').run(id);
    this.db.sql.prepare('DELETE FROM tags WHERE id = ?').run(id);
    return this.list();
  }

  rename(id: number, name: string): TagInfo[] {
    this.db.sql.prepare('UPDATE tags SET name = ? WHERE id = ?').run(name.trim(), id);
    return this.list();
  }

  /** Guarda o nome de um jogo da loja marcado (a "Minha lista" mostra os nomes). */
  rememberName(appId: number, name: string) {
    if (name) this.db.sql.prepare('INSERT INTO app_names(appid, name) VALUES(?, ?) ON CONFLICT(appid) DO UPDATE SET name = excluded.name').run(appId, name);
  }

  appNames(): Record<number, string> {
    const out: Record<number, string> = {};
    for (const r of this.db.sql.prepare('SELECT appid, name FROM app_names').all() as any[]) out[Number(r.appid)] = String(r.name);
    return out;
  }

  set(itemKey: string, tagId: number, on: boolean) {
    if (on) this.db.sql.prepare('INSERT OR IGNORE INTO item_tags(tag_id, item_key) VALUES(?, ?)').run(tagId, itemKey);
    else this.db.sql.prepare('DELETE FROM item_tags WHERE tag_id = ? AND item_key = ?').run(tagId, itemKey);
  }

  /** Tags de vários itens de uma vez: chave → ids das tags. */
  forKeys(keys: string[]): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    if (!keys.length) return out;
    const rows = this.db.sql.prepare(`SELECT tag_id, item_key FROM item_tags WHERE item_key IN (${keys.map(() => '?').join(',')})`).all(...keys) as any[];
    for (const r of rows) (out[r.item_key] ??= []).push(Number(r.tag_id));
    return out;
  }

  /** Todas as marcações (para filtrar listas grandes no renderer sem várias idas e voltas). */
  all(): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    for (const r of this.db.sql.prepare('SELECT tag_id, item_key FROM item_tags').all() as any[]) (out[r.item_key] ??= []).push(Number(r.tag_id));
    return out;
  }

  /**
   * Favorito/zerado de um jogo da biblioteca: grava na coluna do jogo e, se ele tiver appid,
   * também na tag do appid (assim a marcação aparece na loja e na lista da conta Steam).
   */
  setGameFlag(gameId: number, flag: 'favorite' | 'completed', on: boolean) {
    const r = this.db.rawGame(gameId);
    if (!r) return;
    this.db.patchRaw(gameId, flag === 'favorite' ? { favorite: on ? 1 : 0 } : { completed: on ? 1 : 0, completed_at: on ? Date.now() : null });
    const appId = (r.steam_appid ?? r.metadata_appid) as number | null;
    if (appId != null) this.set(appKey(Number(appId)), flag === 'favorite' ? TAG_FAVORITO : TAG_ZERADO, on);
  }

  /** Marcação feita na loja/lista da Steam: vale também para o jogo instalado com esse appid. */
  setAppFlag(appId: number, flag: 'favorite' | 'completed', on: boolean) {
    this.set(appKey(appId), flag === 'favorite' ? TAG_FAVORITO : TAG_ZERADO, on);
    for (const r of this.db.sql.prepare('SELECT id FROM games WHERE steam_appid = ? OR metadata_appid = ?').all(appId, appId) as any[]) {
      this.db.patchRaw(Number(r.id), flag === 'favorite' ? { favorite: on ? 1 : 0 } : { completed: on ? 1 : 0, completed_at: on ? Date.now() : null });
    }
  }
}
