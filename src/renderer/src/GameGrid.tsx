// Grade de capas de jogos da biblioteca (usada em Instalados, Jogos Steam e Jogos Repacks).
import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Play, Plus, Search, Star } from 'lucide-react';
import type { Game } from '@shared/types';
import { api, formatHours, formatLastPlayed, imgUrl } from './format';
import { matches, TagFilterBar, useTags, type TagFilter } from './tagsUi';
import { abrirJogo, useAbrindo } from './abrindo';
import { useAlertasSave } from './SaveAviso';

type Sort = 'ultimo' | 'nome' | 'horas' | 'adicionado';

export function GameCard({ g, onOpen, onToast }: { g: Game; onOpen: (id: number) => void; onToast: (t: string) => void }) {
  const abrindo = useAbrindo().has(g.id) && !g.running;
  const semSave = useAlertasSave().has(g.id) && !g.missing;
  return (
    <div className={`card ${g.running ? 'is-running' : ''} ${g.missing ? 'is-missing' : ''}`} onClick={() => onOpen(g.id)} title={g.name}>
      <div className="cover">
        {g.cover ? <img src={imgUrl(g.cover)!} loading="lazy" alt="" /> : <div className="no-cover">{g.name}</div>}
        <div className="badges">
          {g.favorite && <span className="b fav"><Star size={12} fill="currentColor" /></span>}
          {g.completed && <span className="b done"><CheckCircle2 size={12} /></span>}
          {semSave && <span className="b alerta" title="Save não está sendo guardado: abra o jogo para ver"><AlertTriangle size={12} /></span>}
        </div>
        {!g.missing && (
          <button className="play-mini" title="Jogar" onClick={async (e) => {
            e.stopPropagation();
            void abrirJogo(g, onToast);
          }} disabled={abrindo}><Play size={18} fill="currentColor" /></button>
        )}
      </div>
      <div className="card-name">{g.name}</div>
      <div className="card-sub">{g.running ? 'Jogando agora' : abrindo ? 'Abrindo…' : g.missing ? 'Não instalado' : `${formatHours(g.playtimeSeconds)} · ${formatLastPlayed(g.lastPlayed)}`}</div>
    </div>
  );
}

/** Biblioteca filtrável: busca, ordenação e tags. `base` decide quais jogos entram (ex.: só repacks). */
export function LibraryView({ games, base, onOpen, onToast, header, allowAdd }: {
  games: Game[];
  base: (g: Game) => boolean;
  onOpen: (id: number) => void;
  onToast: (t: string) => void;
  header?: React.ReactNode;
  allowAdd?: boolean;
}) {
  const { tags, marks } = useTags();
  const [filters, setFilters] = useState<TagFilter[]>([]);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>('ultimo');
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const showMissing = filters.includes('nao-instalado');
    const list = games.filter((g) => base(g) && !g.hidden && (showMissing || !g.missing)
      && matches({ game: g, appId: g.steamAppId ?? g.metadataAppId, installed: !g.missing }, filters, marks)
      && (!q || g.name.toLowerCase().includes(q)));
    const by: Record<Sort, (a: Game, b: Game) => number> = {
      nome: (a, b) => a.name.localeCompare(b.name, 'pt-BR'),
      ultimo: (a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0) || a.name.localeCompare(b.name, 'pt-BR'),
      horas: (a, b) => b.playtimeSeconds - a.playtimeSeconds,
      adicionado: (a, b) => b.addedAt - a.addedAt,
    };
    return list.sort(by[sort]);
  }, [games, base, filters, marks, query, sort]);

  return (
    <>
      {header}
      <div className="lib-tools">
        <div className="search-box">
          <Search size={16} />
          <input className="search" placeholder="Buscar…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
          <option value="ultimo">Jogado por último</option>
          <option value="nome">Nome</option>
          <option value="horas">Horas jogadas</option>
          <option value="adicionado">Adicionado recentemente</option>
        </select>
        {allowAdd && (
          <button onClick={async () => { const p = await api().pickExe(); if (p) { const g = await api().addGameManual(p); if (g) onOpen(g.id); } }}><Plus size={16} /> Adicionar jogo</button>
        )}
      </div>
      <TagFilterBar tags={tags} value={filters} onChange={setFilters} />
      <section className="grid">
        {visible.map((g) => <GameCard key={g.id} g={g} onOpen={onOpen} onToast={onToast} />)}
        {!visible.length && <div className="empty">Nenhum jogo aqui.</div>}
      </section>
    </>
  );
}
