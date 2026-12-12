import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Game } from '@shared/types';
import { api, formatHours, formatLastPlayed, imgUrl } from './format';
import { GameDetail } from './GameDetail';
import { SettingsPage } from './SettingsPage';
import { SteamPage } from './SteamPage';
import { StorePage } from './StorePage';
import { MainAccountModal } from './MainAccountModal';

type Filter = 'todos' | 'favoritos' | 'zerados' | 'nao-zerados' | 'jogando' | 'steam' | 'repacks' | 'nao-instalados' | 'ocultos';
type Sort = 'nome' | 'ultimo' | 'horas' | 'adicionado';

const FILTERS: { id: Filter; label: string; icon: string; test: (g: Game) => boolean }[] = [
  { id: 'todos', label: 'Todos', icon: '▦', test: (g) => !g.hidden && !g.missing },
  { id: 'favoritos', label: 'Favoritos', icon: '★', test: (g) => g.favorite && !g.hidden },
  { id: 'jogando', label: 'Jogados recentemente', icon: '◷', test: (g) => g.recentSeconds > 0 && !g.hidden },
  { id: 'zerados', label: 'Zerados', icon: '✔', test: (g) => g.completed && !g.hidden },
  { id: 'nao-zerados', label: 'Não zerados', icon: '○', test: (g) => !g.completed && !g.hidden && !g.missing },
  { id: 'steam', label: 'Steam', icon: '◆', test: (g) => g.source === 'steam' && !g.hidden && !g.missing },
  { id: 'repacks', label: 'Repacks e outros', icon: '◇', test: (g) => g.source !== 'steam' && !g.hidden && !g.missing },
  { id: 'nao-instalados', label: 'Não instalados', icon: '⤓', test: (g) => g.missing && !g.hidden },
  { id: 'ocultos', label: 'Ocultos', icon: '⊘', test: (g) => g.hidden },
];

export function App() {
  const [games, setGames] = useState<Game[]>([]);
  const [filter, setFilter] = useState<Filter>('todos');
  const [sort, setSort] = useState<Sort>('ultimo');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [page, setPage] = useState<'biblioteca' | 'config' | 'steam' | 'loja'>('biblioteca');
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);

  const reload = useCallback(async () => setGames(await api().listGames()), []);

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);

  useEffect(() => {
    void reload();
    let timer: number | undefined;
    const off = api().onEvent((e) => {
      if ((e.type === 'toast' || e.type === 'update-available') && e.message) toast(e.message);
      if (e.type === 'update-progress') return;
      // junta várias mudanças seguidas numa recarga só
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void reload(), 300);
    });
    // atualiza as horas do jogo aberto de tempos em tempos
    const iv = window.setInterval(() => void reload(), 60_000);
    return () => { off(); window.clearInterval(iv); };
  }, [reload, toast]);

  const counts = useMemo(() => Object.fromEntries(FILTERS.map((f) => [f.id, games.filter(f.test).length])), [games]);

  const visible = useMemo(() => {
    const f = FILTERS.find((x) => x.id === filter)!;
    const q = query.trim().toLowerCase();
    const list = games.filter((g) => f.test(g) && (!q || g.name.toLowerCase().includes(q)));
    const by: Record<Sort, (a: Game, b: Game) => number> = {
      nome: (a, b) => a.name.localeCompare(b.name, 'pt-BR'),
      ultimo: (a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0) || a.name.localeCompare(b.name, 'pt-BR'),
      horas: (a, b) => b.playtimeSeconds - a.playtimeSeconds,
      adicionado: (a, b) => b.addedAt - a.addedAt,
    };
    return list.sort(by[sort]);
  }, [games, filter, query, sort]);

  const running = games.filter((g) => g.running);
  const current = games.find((g) => g.id === selected) ?? null;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">Niw<span>Launcher</span></div>
        <nav>
          {FILTERS.map((f) => (
            <button key={f.id} className={page === 'biblioteca' && filter === f.id ? 'active' : ''} onClick={() => { setPage('biblioteca'); setFilter(f.id); setSelected(null); }}>
              <span className="ico">{f.icon}</span>{f.label}<span className="count">{counts[f.id]}</span>
            </button>
          ))}
        </nav>
        <div className="spacer" />
        {running.length > 0 && (
          <div className="now-playing">
            <div className="label">Jogando agora</div>
            {running.map((g) => <div key={g.id} className="np-item" onClick={() => { setPage('biblioteca'); setSelected(g.id); }}>● {g.name}</div>)}
          </div>
        )}
        <button className={`settings-btn ${page === 'loja' ? 'active' : ''}`} onClick={() => setPage('loja')}>⤓ Loja de repacks</button>
        <button className={`settings-btn ${page === 'steam' ? 'active' : ''}`} onClick={() => setPage('steam')}>◆ Contas Steam</button>
        <button className={`settings-btn ${page === 'config' ? 'active' : ''}`} onClick={() => setPage('config')}>⚙ Configurações</button>
      </aside>

      <main className="content">
        {page === 'loja' ? (
          <StorePage onToast={toast} />
        ) : page === 'steam' ? (
          <SteamPage onToast={toast} />
        ) : page === 'config' ? (
          <SettingsPage onToast={toast} onChanged={reload} />
        ) : current ? (
          <GameDetail game={current} onBack={() => setSelected(null)} onChanged={reload} onToast={toast} />
        ) : (
          <>
            <header className="toolbar">
              <input className="search" placeholder="Buscar jogo…" value={query} onChange={(e) => setQuery(e.target.value)} />
              <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                <option value="ultimo">Jogado por último</option>
                <option value="nome">Nome</option>
                <option value="horas">Horas jogadas</option>
                <option value="adicionado">Adicionado recentemente</option>
              </select>
              <button onClick={async () => { const p = await api().pickExe(); if (p) { const g = await api().addGameManual(p); await reload(); if (g) setSelected(g.id); } }}>+ Adicionar jogo</button>
            </header>
            <section className="grid">
              {visible.map((g) => (
                <div key={g.id} className={`card ${g.running ? 'is-running' : ''}`} onClick={() => setSelected(g.id)} title={g.name}>
                  <div className="cover">
                    {g.cover ? <img src={imgUrl(g.cover)!} loading="lazy" alt="" /> : <div className="no-cover">{g.name}</div>}
                    <div className="badges">
                      {g.favorite && <span className="b fav">★</span>}
                      {g.completed && <span className="b done">✔</span>}
                    </div>
                    <button className="play-mini" onClick={async (e) => {
                      e.stopPropagation();
                      const r = await api().launchGame(g.id);
                      if (!r.ok || r.message) toast(r.message ?? 'Não consegui abrir');
                    }}>▶</button>
                  </div>
                  <div className="card-name">{g.name}</div>
                  <div className="card-sub">{g.running ? 'Jogando agora' : `${formatHours(g.playtimeSeconds)} · ${formatLastPlayed(g.lastPlayed)}`}</div>
                </div>
              ))}
              {!visible.length && <div className="empty">Nenhum jogo aqui.</div>}
            </section>
          </>
        )}
      </main>

      <MainAccountModal onDone={reload} />
      <div className="toasts">{toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}</div>
    </div>
  );
}
