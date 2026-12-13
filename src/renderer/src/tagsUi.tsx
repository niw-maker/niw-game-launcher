// Tags: barra de filtros (usada em todas as abas) e editor de tags de um item.
import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Circle, HardDriveDownload, Plus, Star, Tag, X } from 'lucide-react';
import type { Game, TagInfo } from '@shared/types';
import { api } from './format';

/** Filtros fixos + 't:<id>' para as tags do usuário. */
export type TagFilter = 'fav' | 'zerado' | 'nao-zerado' | 'nao-instalado' | `t:${number}`;

export const BUILTIN: { id: TagFilter; label: string; icon: typeof Star }[] = [
  { id: 'fav', label: 'Favoritos', icon: Star },
  { id: 'zerado', label: 'Zerados', icon: CheckCircle2 },
  { id: 'nao-zerado', label: 'Não zerados', icon: Circle },
  { id: 'nao-instalado', label: 'Não instalados', icon: HardDriveDownload },
];

/** Estado das tags: lista e todas as marcações; recarrega quando algo muda. */
export function useTags() {
  const [tags, setTags] = useState<TagInfo[]>([]);
  const [marks, setMarks] = useState<Record<string, number[]>>({});
  const reload = useCallback(async () => {
    const [t, m] = await Promise.all([api().tagsList(), api().tagsAll()]);
    setTags(t);
    setMarks(m);
  }, []);
  useEffect(() => {
    void reload();
    return api().onEvent((e) => { if (e.type === 'library-changed') void reload(); });
  }, [reload]);
  return { tags, marks, reload };
}

/** O que se sabe de um item para filtrar: jogo da biblioteca e/ou appid. */
export interface Taggable { game?: Game | null; appId?: number | null; installed: boolean }

export function itemTags(it: Taggable, marks: Record<string, number[]>): number[] {
  const out = new Set<number>(it.game?.tags ?? []);
  if (it.appId != null) for (const t of marks[`app:${it.appId}`] ?? []) out.add(t);
  if (it.game) for (const t of marks[`game:${it.game.id}`] ?? []) out.add(t);
  return [...out];
}

export function matches(it: Taggable, filters: TagFilter[], marks: Record<string, number[]>): boolean {
  if (!filters.length) return true;
  const ids = itemTags(it, marks);
  const fav = !!it.game?.favorite || ids.includes(-1);
  const done = !!it.game?.completed || ids.includes(-2);
  return filters.every((f) => {
    if (f === 'fav') return fav;
    if (f === 'zerado') return done;
    if (f === 'nao-zerado') return !done;
    if (f === 'nao-instalado') return !it.installed;
    return ids.includes(Number(f.slice(2)));
  });
}

export function TagFilterBar({ tags, value, onChange, hide = [] }: {
  tags: TagInfo[];
  value: TagFilter[];
  onChange: (v: TagFilter[]) => void;
  hide?: TagFilter[];
}) {
  const toggle = (id: TagFilter) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  return (
    <div className="tagbar">
      {BUILTIN.filter((b) => !hide.includes(b.id)).map((b) => (
        <button key={b.id} className={`chip ${value.includes(b.id) ? 'on' : ''}`} onClick={() => toggle(b.id)}><b.icon size={14} />{b.label}</button>
      ))}
      {tags.map((t) => {
        const id = `t:${t.id}` as TagFilter;
        return <button key={t.id} className={`chip custom ${value.includes(id) ? 'on' : ''}`} onClick={() => toggle(id)}><Tag size={13} />{t.name}</button>;
      })}
      {value.length > 0 && <button className="chip clear" onClick={() => onChange([])}><X size={13} />Limpar</button>}
    </div>
  );
}

/** Editor de tags de um item (jogo da biblioteca ou jogo da loja/Steam pelo appid). */
export function TagEditor({ itemKey, name, current, tags, onChanged, compact }: {
  itemKey: string;
  name?: string;
  current: number[];
  tags: TagInfo[];
  onChanged: () => void;
  compact?: boolean;
}) {
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const toggle = async (id: number) => { await api().tagSet(itemKey, id, !current.includes(id), name); onChanged(); };
  const create = async () => {
    const n = newName.trim();
    if (!n) return;
    const list = await api().tagCreate(n);
    const t = list.find((x) => x.name.toLowerCase() === n.toLowerCase());
    if (t) await api().tagSet(itemKey, t.id, true, name);
    setNewName('');
    setCreating(false);
    onChanged();
  };
  return (
    <div className={`tag-editor ${compact ? 'compact' : ''}`}>
      {tags.map((t) => (
        <button key={t.id} className={`chip custom ${current.includes(t.id) ? 'on' : ''}`} onClick={() => toggle(t.id)}><Tag size={13} />{t.name}</button>
      ))}
      {creating ? (
        <span className="chip-input">
          <input autoFocus placeholder="nova tag" value={newName} onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void create(); if (e.key === 'Escape') setCreating(false); }} />
          <button className="chip on" onClick={() => void create()}>Criar</button>
        </span>
      ) : (
        <button className="chip ghost" onClick={() => setCreating(true)}><Plus size={13} />Nova tag</button>
      )}
    </div>
  );
}
