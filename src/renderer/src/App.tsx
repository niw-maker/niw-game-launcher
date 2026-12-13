import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2, Circle, Clock, Download, EyeOff, Gamepad2, HardDriveDownload, LayoutGrid, Package, Play, Plus, Search, Settings, Star, Store,
} from 'lucide-react';
import type { Game } from '@shared/types';
import { api, formatHours, formatLastPlayed, imgUrl } from './format';
import { GameDetail } from './GameDetail';
import { SettingsPage } from './SettingsPage';
import { SteamPage } from './SteamPage';
import { StorePage } from './StorePage';
import { MainAccountModal } from './MainAccountModal';

type Filter = 'todos' | 'favoritos' | 'zerados' | 'nao-zerados' | 'jogando' | 'steam' | 'repacks' | 'nao-instalados' | 'ocultos';
type Sort = 'nome' | 'ultimo' | 'horas' | 'adicionado';
type Page = 'biblioteca' | 'config' | 'steam' | 'loja';

const FILTERS: { id: Filter; label: string; icon: typeof Star; test: (g: Game) => boolean }[] = [
  { id: 'todos', label: 'Todos', icon: LayoutGrid, test: (g) => !g.hidden && !g.missing },
  { id: 'favoritos', label: 'Favoritos', icon: Star, test: (g) => g.favorite && !g.hidden },
  { id: 'jogando', label: 'Jogados recentemente', icon: Clock, test: (g) => g.recentSeconds > 0 && !g.hidden },
  { id: 'zerados', label: 'Zerados', icon: CheckCircle2, test: (g) => g.completed && !g.hidden },
  { id: 'nao-zerados', label: 'Não zerados', icon: Circle, test: (g) => !g.completed && !g.hidden && !g.missing },
  { id: 'steam', label: 'Jogos da Steam', icon: Gamepad2, test: (g) => g.source === 'steam' && !g.hidden && !g.missing },
  { id: 'repacks', label: 'Repacks e outros', icon: Package, test: (g) => g.source !== 'steam' && !g.hidden && !g.missing },
  { id: 'nao-instalados', label: 'Não instalados', icon: HardDriveDownload, test: (g) => g.missing && !g.hidden },
  { id: 'ocultos', label: 'Ocultos', icon: EyeOff, test: (g) => g.hidden },
];

export function App() {
  const [games, setGames] = useState<Game[]>([]);
  const [filter, setFilter] = useState<Filter>('todos');
  const [sort, setSort] = useState<Sort>('ultimo');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<number | null>(null);
  const [page, setPage] = useState<Page>('biblioteca');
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

  // "Continue jogando": os 6 jogados por último que ainda estão instalados
  const recent = useMemo(() => games.filter((g) => g.lastPlayed && !g.missing && !g.hidden && g.trackPlaytime)
    .sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0)).slice(0, 6), [games]);

  const running = games.filter((g) => g.running);
  const current = games.find((g) => g.id === selected) ?? null;
  const go = (p: Page) => { setPage(p); setSelected(null); };
  const launch = async (g: Game) => {
    const r = await api().launchGame(g.id);
    if (!r.ok || r.message) toast(r.message ?? 'Não consegui abrir');
  };

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img src="./icon.png" alt="" />
          <div>Niw<span>Launcher</span></div>
        </div>

        <div className="nav-title">Biblioteca</div>
        <nav>
          {FILTERS.map((f) => (
            <button key={f.id} className={page === 'biblioteca' && filter === f.id ? 'active' : ''} onClick={() => { go('biblioteca'); setFilter(f.id); }}>
              <f.icon size={17} strokeWidth={2} />{f.label}<span className="count">{counts[f.id]}</span>
            </button>
          ))}
        </nav>

        <div className="nav-title">Mais</div>
        <nav>
          <button className={page === 'loja' ? 'active' : ''} onClick={() => go('loja')}><Store size={17} />Loja de repacks</button>
          <button className={page === 'steam' ? 'active' : ''} onClick={() => go('steam')}><Gamepad2 size={17} />Steam</button>
          <button className={page === 'config' ? 'active' : ''} onClick={() => go('config')}><Settings size={17} />Configurações</button>
        </nav>

        <div className="spacer" />
        {running.length > 0 && (
          <div className="now-playing">
            <div className="label"><span className="dot" />Jogando agora</div>
            {running.map((g) => <div key={g.id} className="np-item" onClick={() => { setPage('biblioteca'); setSelected(g.id); }}>{g.name}</div>)}
          </div>
        )}
      </aside>

      <main className="content">
        {page === 'loja' ? (
          <StorePage onToast={toast} />
        ) : page === 'steam' ? (
          <SteamPage onToast={toast} onOpenGame={(id) => { setPage('biblioteca'); setSelected(id); }} />
        ) : page === 'config' ? (
          <SettingsPage onToast={toast} onChanged={reload} />
        ) : current ? (
          <GameDetail game={current} onBack={() => setSelected(null)} onChanged={reload} onToast={toast} />
        ) : (
          <>
            <header className="toolbar">
              <div className="search-box">
                <Search size={16} />
                <input className="search" placeholder="Buscar na biblioteca…" value={query} onChange={(e) => setQuery(e.target.value)} />
              </div>
              <select value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                <option value="ultimo">Jogado por último</option>
                <option value="nome">Nome</option>
                <option value="horas">Horas jogadas</option>
                <option value="adicionado">Adicionado recentemente</option>
              </select>
              <button onClick={async () => { const p = await api().pickExe(); if (p) { const g = await api().addGameManual(p); await reload(); if (g) setSelected(g.id); } }}><Plus size={16} /> Adicionar jogo</button>
            </header>

            {filter === 'todos' && !query && recent.length > 0 && (
              <section className="continue">
                <h2>Continue jogando</h2>
                <div className="continue-row">
                  {recent.map((g) => (
                    <div key={g.id} className="continue-card" style={g.hero ? { backgroundImage: `url("${imgUrl(g.hero)}")` } : undefined} onClick={() => setSelected(g.id)}>
                      <div className="continue-fade" />
                      <div className="continue-info">
                        <b>{g.name}</b>
                        <span>{g.running ? 'Jogando agora' : `${formatHours(g.playtimeSeconds)} · ${formatLastPlayed(g.lastPlayed)}`}</span>
                      </div>
                      <button className="round-play" title="Jogar" onClick={(e) => { e.stopPropagation(); void launch(g); }}><Play size={18} fill="currentColor" /></button>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="grid">
              {visible.map((g) => (
                <div key={g.id} className={`card ${g.running ? 'is-running' : ''}`} onClick={() => setSelected(g.id)} title={g.name}>
                  <div className="cover">
                    {g.cover ? <img src={imgUrl(g.cover)!} loading="lazy" alt="" /> : <div className="no-cover">{g.name}</div>}
                    <div className="badges">
                      {g.favorite && <span className="b fav"><Star size={12} fill="currentColor" /></span>}
                      {g.completed && <span className="b done"><CheckCircle2 size={12} /></span>}
                    </div>
                    <button className="play-mini" title="Jogar" onClick={(e) => { e.stopPropagation(); void launch(g); }}><Play size={18} fill="currentColor" /></button>
                  </div>
                  <div className="card-name">{g.name}</div>
                  <div className="card-sub">{g.running ? 'Jogando agora' : `${formatHours(g.playtimeSeconds)} · ${formatLastPlayed(g.lastPlayed)}`}</div>
                </div>
              ))}
              {!visible.length && <div className="empty"><Download size={28} /> Nenhum jogo aqui.</div>}
            </section>
          </>
        )}
      </main>

      <MainAccountModal onDone={reload} />
      <div className="toasts">{toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}</div>
    </div>
  );
}
