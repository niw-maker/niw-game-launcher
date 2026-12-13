import { useCallback, useEffect, useState } from 'react';
import { Gamepad2, Package, Settings, Swords } from 'lucide-react';
import type { Game } from '@shared/types';
import { api } from './format';
import { GameDetail } from './GameDetail';
import { InstalledPage } from './InstalledPage';
import { RepacksPage } from './RepacksPage';
import { SettingsPage } from './SettingsPage';
import { SteamPage } from './SteamPage';
import { MainAccountModal } from './MainAccountModal';

type Page = 'instalados' | 'steam' | 'repacks' | 'config';

const NAV: { id: Page; label: string; icon: typeof Gamepad2 }[] = [
  { id: 'instalados', label: 'Instalados', icon: Swords },
  { id: 'steam', label: 'Jogos Steam', icon: Gamepad2 },
  { id: 'repacks', label: 'Jogos Repacks', icon: Package },
  { id: 'config', label: 'Configurações', icon: Settings },
];

export function App() {
  const [games, setGames] = useState<Game[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [page, setPage] = useState<Page>('instalados');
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

  const running = games.filter((g) => g.running);
  const current = games.find((g) => g.id === selected) ?? null;
  const open = (id: number) => setSelected(id);

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <img src="./icon.png" alt="" />
          <div className="brand-name">NIW<span>LAUNCHER</span></div>
        </div>
        <nav>
          {NAV.map((n) => (
            <button key={n.id} className={page === n.id && !current ? 'active' : ''} onClick={() => { setPage(n.id); setSelected(null); }}>
              <n.icon size={19} strokeWidth={2} />{n.label}
            </button>
          ))}
        </nav>
        <div className="spacer" />
        {running.length > 0 && (
          <div className="now-playing">
            <div className="label"><span className="dot" />Jogando agora</div>
            {running.map((g) => <div key={g.id} className="np-item" onClick={() => setSelected(g.id)}>{g.name}</div>)}
          </div>
        )}
      </aside>

      <main className="content">
        {current ? (
          <GameDetail game={current} onBack={() => setSelected(null)} onChanged={reload} onToast={toast} />
        ) : page === 'instalados' ? (
          <InstalledPage games={games} onOpen={open} onToast={toast} />
        ) : page === 'steam' ? (
          <SteamPage games={games} onToast={toast} onOpenGame={open} />
        ) : page === 'repacks' ? (
          <RepacksPage games={games} onOpen={open} onToast={toast} />
        ) : (
          <SettingsPage onToast={toast} onChanged={reload} />
        )}
      </main>

      <MainAccountModal onDone={reload} />
      <div className="toasts">{toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}</div>
    </div>
  );
}
