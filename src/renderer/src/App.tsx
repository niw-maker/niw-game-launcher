import { useCallback, useEffect, useState } from 'react';
import { ArrowUpCircle, Download, Gamepad2, Loader2, MessageSquareWarning, Package, Settings, Swords } from 'lucide-react';
import type { DownloadItem, Game, UpdateInfo } from '@shared/types';
import { useAbrindo } from './abrindo';
import { api } from './format';
import { GameDetail } from './GameDetail';
import { InstalledPage } from './InstalledPage';
import { RepacksPage } from './RepacksPage';
import { SettingsPage } from './SettingsPage';
import { SteamPage } from './SteamPage';
import { MainAccountModal } from './MainAccountModal';
import { FeedbackModal } from './FeedbackModal';
import { ACTIVE_STATUS, DownloadsPage } from './DownloadsPage';
import { bytes } from './StorePage';

type Page = 'instalados' | 'steam' | 'repacks' | 'config' | 'downloads';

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
  const [feedback, setFeedback] = useState(false);
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [nova, setNova] = useState<UpdateInfo | null>(null);
  const [atualizando, setAtualizando] = useState<number | null>(null);
  const abrindo = useAbrindo();

  const reload = useCallback(async () => setGames(await api().listGames()), []);

  const toast = useCallback((text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5000);
  }, []);

  useEffect(() => {
    void reload();
    // versão nova: botão fixo no menu (sem precisar ir às Configurações)
    void api().checkUpdate().then((r) => setNova(r.info?.available ? r.info : null));
    let timer: number | undefined;
    const off = api().onEvent((e) => {
      if ((e.type === 'toast' || e.type === 'update-available') && e.message) toast(e.message);
      if (e.type === 'abrir-jogo' && e.gameId != null) setSelected(e.gameId);
      if (e.type === 'update-available') void api().checkUpdate().then((r) => setNova(r.info?.available ? r.info : null));
      if (e.type === 'update-progress') { if (e.progress != null) setAtualizando(e.progress); return; }
      // junta várias mudanças seguidas numa recarga só
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void reload(), 300);
    });
    // resumo dos downloads no botão de baixo
    const loadDl = async () => setDownloads(await api().downloads());
    void loadDl();
    const ivDl = window.setInterval(() => void loadDl(), 2000);
    // atualiza as horas do jogo aberto de tempos em tempos
    const iv = window.setInterval(() => void reload(), 60_000);
    return () => { off(); window.clearInterval(iv); window.clearInterval(ivDl); };
  }, [reload, toast]);

  const running = games.filter((g) => g.running);
  const current = games.find((g) => g.id === selected) ?? null;
  const open = (id: number) => setSelected(id);
  const goDownloads = () => { setPage('downloads'); setSelected(null); };
  const activeDl = downloads.filter((d) => ACTIVE_STATUS.includes(d.status));
  const dlTotal = activeDl.reduce((a, d) => a + (d.total ?? 0), 0);
  const dlPct = dlTotal ? Math.min(100, (activeDl.reduce((a, d) => a + d.done, 0) / dlTotal) * 100) : 0;
  const dlSpeed = activeDl.reduce((a, d) => a + (d.speed ?? 0), 0);
  const dlDone = downloads.filter((d) => d.status === 'concluído').length;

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
        <button className={`dl-tab ${page === 'downloads' && !current ? 'active' : ''}`} onClick={goDownloads}>
          <div className="dl-tab-row">
            <Download size={18} />
            <span className="grow">Downloads</span>
            {activeDl.length > 0 ? <span className="dl-badge">{activeDl.length}</span> : dlDone > 0 ? <span className="dl-badge done">{dlDone} pronto{dlDone > 1 ? 's' : ''}</span> : null}
          </div>
          {activeDl.length > 0 && (
            <>
              <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.max(2, dlPct)}%` }} /></div>
              <div className="dl-tab-info">{Math.floor(dlPct)}%{dlSpeed ? ` · ${bytes(dlSpeed)}/s` : ''}</div>
            </>
          )}
        </button>
        {nova && (
          <button className="update-btn" disabled={atualizando != null} title={nova.notes ?? ''} onClick={async () => {
            setAtualizando(0);
            const r = await api().installUpdate();
            if (!r.ok) { toast(r.message ?? 'Não consegui atualizar'); setAtualizando(null); }
          }}>
            <ArrowUpCircle size={17} />{atualizando != null ? `Baixando ${Math.round(atualizando)}%` : `Atualizar para ${nova.latest}`}
          </button>
        )}
        <button className="feedback-btn" onClick={() => setFeedback(true)}><MessageSquareWarning size={17} />Feedback</button>
      </aside>

      <main className="content">
        {current ? (
          <GameDetail game={current} onBack={() => setSelected(null)} onChanged={reload} onToast={toast} />
        ) : page === 'instalados' ? (
          <InstalledPage games={games} onOpen={open} onToast={toast} />
        ) : page === 'steam' ? (
          <SteamPage games={games} onToast={toast} onOpenGame={open} />
        ) : page === 'repacks' ? (
          <RepacksPage games={games} onOpen={open} onToast={toast} onGoDownloads={goDownloads} />
        ) : page === 'downloads' ? (
          <DownloadsPage onToast={toast} />
        ) : (
          <SettingsPage onToast={toast} onChanged={reload} />
        )}
      </main>

      <MainAccountModal onDone={reload} />
      {feedback && <FeedbackModal onClose={() => setFeedback(false)} onToast={toast} />}
      <div className="toasts">
        {[...abrindo].filter(([id]) => !games.find((g) => g.id === id)?.running).map(([id, nome]) => (
          <div key={`abrindo-${id}`} className="toast abrindo"><Loader2 size={16} className="gira" /><span>Abrindo <b>{nome}</b>… jogos grandes podem levar um tempo para aparecer.</span></div>
        ))}
        {toasts.map((t) => <div key={t.id} className="toast">{t.text}</div>)}
      </div>
    </div>
  );
}
