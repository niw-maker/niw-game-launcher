// Aba "Jogos Steam": Steam principal (Biblioteca, Instalados) e Steams do launcher (Biblioteca, Instalados, Contas e login).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, Download, LogIn, MoreHorizontal, Play, RefreshCw, Search, Star } from 'lucide-react';
import type { Game, SteamLibItem, SteamStatus } from '@shared/types';
import { api, formatHours } from './format';
import { LibraryView } from './GameGrid';
import { itemTags, matches, TagEditor, TagFilterBar, useTags, type TagFilter } from './tagsUi';

type Scope = 'principal' | 'launcher';
type Sub = 'biblioteca' | 'instalados' | 'contas';

export function SteamPage({ games, onToast, onOpenGame }: { games: Game[]; onToast: (t: string) => void; onOpenGame: (id: number) => void }) {
  const [scope, setScope] = useState<Scope>('principal');
  const [sub, setSub] = useState<Sub>('biblioteca');
  const [st, setSt] = useState<SteamStatus | null>(null);
  const [info, setInfo] = useState<{ linked: string[]; counts: Record<string, number> }>({ linked: [], counts: {} });
  const reload = useCallback(async () => {
    setSt(await api().steamStatus());
    setInfo(await api().accountGamesInfo());
  }, []);
  useEffect(() => {
    void reload();
    return api().onEvent((e) => { if (e.type === 'steam-changed') void reload(); });
  }, [reload]);

  if (!st) return null;
  const main = st.accounts.find((a) => a.isMainAccount);
  const extraIds = st.accounts.filter((a) => !a.isMainAccount).map((a) => a.steamId64);
  const owned = (g: Game) => {
    if (g.source !== 'steam') return false;
    const owner = g.steamAccount ?? g.steamOwner;
    return scope === 'principal' ? (!owner || owner === main?.steamId64) : (!!owner && extraIds.includes(owner));
  };
  const subs: [Sub, string][] = scope === 'principal'
    ? [['biblioteca', 'Biblioteca'], ['instalados', 'Instalados']]
    : [['biblioteca', 'Biblioteca'], ['instalados', 'Instalados'], ['contas', 'Contas e login']];

  return (
    <div className="page-wide">
      <header className="page-head">
        <h1>Jogos Steam</h1>
        <div className="tabs big">
          <button className={scope === 'principal' ? 'on' : ''} onClick={() => { setScope('principal'); if (sub === 'contas') setSub('biblioteca'); }}>Steam principal</button>
          <button className={scope === 'launcher' ? 'on' : ''} onClick={() => setScope('launcher')}>Steams do launcher</button>
        </div>
        <div className="tabs">
          {subs.map(([id, label]) => <button key={id} className={sub === id ? 'on' : ''} onClick={() => setSub(id)}>{label}</button>)}
        </div>
      </header>

      {sub === 'biblioteca' && <SteamLibrary key={scope} scope={scope} st={st} info={info} onToast={onToast} onOpenGame={onOpenGame} onReload={reload} />}
      {sub === 'instalados' && <LibraryView games={games} base={owned} onOpen={onOpenGame} onToast={onToast} />}
      {sub === 'contas' && <AccountsPanel st={st} info={info} onToast={onToast} onReload={reload} setSt={setSt} />}
    </div>
  );
}

function SteamLibrary({ scope, st, info, onToast, onOpenGame, onReload }: {
  scope: Scope; st: SteamStatus; info: { linked: string[]; counts: Record<string, number> };
  onToast: (t: string) => void; onOpenGame: (id: number) => void; onReload: () => void;
}) {
  const [items, setItems] = useState<SteamLibItem[] | null>(null);
  const [filters, setFilters] = useState<TagFilter[]>([]);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<SteamLibItem | null>(null);
  const { tags, marks, reload: reloadTags } = useTags();
  const load = useCallback(async () => setItems(await api().steamLibrary(scope)), [scope]);
  useEffect(() => {
    void load();
    return api().onEvent((e) => { if (e.type === 'steam-changed' || e.type === 'library-changed') void load(); });
  }, [load]);

  const main = st.accounts.find((a) => a.isMainAccount);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (items ?? []).filter((it) => (!q || it.name.toLowerCase().includes(q)) && matches({ appId: it.appId, installed: it.installed }, filters, marks));
  }, [items, query, filters, marks]);

  const login = async () => {
    setBusy(true);
    try { const r = await api().accountGamesLogin(); onToast(r.message ?? (r.ok ? 'Pronto' : 'Falhou')); onReload(); await load(); } finally { setBusy(false); }
  };
  const flag = async (it: SteamLibItem, f: 'favorite' | 'completed') => {
    const ids = itemTags({ appId: it.appId, installed: it.installed }, marks);
    const on = !ids.includes(f === 'favorite' ? -1 : -2);
    await api().setAppFlag(it.appId, f, on, it.name);
    await reloadTags();
  };

  const mainLinked = !!main && info.linked.includes(main.steamId64);
  return (
    <>
      <div className="lib-banner">
        {scope === 'principal' ? (
          <span>
            Conta <b>{main ? main.personaName || main.accountName : '(escolha em Configurações)'}</b> · {items?.length ?? '…'} jogos na lista
            {mainLinked ? ' (lista da loja da Steam)' : ' (lista do Playnite)'}
          </span>
        ) : (
          <span>{items?.length ?? '…'} jogos das contas compradas · leia a lista completa de cada conta em "Contas e login"</span>
        )}
        <div className="row">
          {scope === 'principal' && (mainLinked
            ? <button disabled={busy} onClick={async () => { setBusy(true); try { const r = await api().accountGamesRefresh(main!.steamId64); onToast(r.message ?? ''); await load(); } finally { setBusy(false); } }}><RefreshCw size={15} /> Atualizar lista</button>
            : <button className="primary" disabled={busy} onClick={login}><LogIn size={15} /> {busy ? 'Esperando o login…' : 'Ler a lista completa pela loja'}</button>)}
        </div>
      </div>
      <div className="lib-tools">
        <div className="search-box">
          <Search size={16} />
          <input className="search" placeholder={`Buscar entre ${items?.length ?? 0} jogos…`} value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
      </div>
      <TagFilterBar tags={tags} value={filters} onChange={setFilters} />
      <div className="owned-grid">
        {visible.slice(0, 400).map((it) => {
          const ids = itemTags({ appId: it.appId, installed: it.installed }, marks);
          return (
            <div key={`${it.steamId}-${it.appId}`} className={`owned-card ${it.installed ? 'installed' : ''}`}>
              <img src={`https://cdn.akamai.steamstatic.com/steam/apps/${it.appId}/header.jpg`} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
              <div className="owned-info">
                <b title={it.name}>{it.name}</b>
                <span className="muted small">{scope === 'launcher' ? `${it.account} · ` : ''}{it.installed ? 'instalado' : 'não instalado'}{it.playtimeSeconds ? ` · ${formatHours(it.playtimeSeconds)}` : ''}</span>
              </div>
              <div className="owned-actions">
                <button className={`icon-btn ${ids.includes(-1) ? 'on-fav' : ''}`} title="Favorito" onClick={() => flag(it, 'favorite')}><Star size={15} fill={ids.includes(-1) ? 'currentColor' : 'none'} /></button>
                <button className={`icon-btn ${ids.includes(-2) ? 'on-done' : ''}`} title="Zerado" onClick={() => flag(it, 'completed')}><CheckCircle2 size={15} /></button>
                <button className="icon-btn" title="Tags" onClick={() => setEditing(it)}><MoreHorizontal size={15} /></button>
                {it.installed && it.gameId
                  ? <button className="primary" onClick={() => onOpenGame(it.gameId!)}><Play size={14} fill="currentColor" /> Abrir</button>
                  : <button onClick={async () => { await api().steamInstall(it.appId); onToast(`Pedido enviado à Steam: ${it.name}`); }}><Download size={14} /> Instalar</button>}
              </div>
            </div>
          );
        })}
      </div>
      {editing && (
        <div className="modal-bg" onClick={() => setEditing(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h2>Tags de {editing.name}</h2>
            <TagEditor itemKey={`app:${editing.appId}`} name={editing.name} current={itemTags({ appId: editing.appId, installed: editing.installed }, marks).filter((x) => x > 0)} tags={tags} onChanged={() => void reloadTags()} />
          </div>
        </div>
      )}
    </>
  );
}

function AccountsPanel({ st, info, onToast, onReload, setSt }: {
  st: SteamStatus; info: { linked: string[]; counts: Record<string, number> };
  onToast: (t: string) => void; onReload: () => void; setSt: (s: SteamStatus) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const own = st.accounts.filter((a) => a.inOwnSteam);
  const pending = st.accounts.filter((a) => !a.inOwnSteam && !a.isMainAccount);
  const run = async (key: string, fn: () => Promise<{ ok: boolean; message?: string }>) => {
    setBusy(key);
    try { const r = await fn(); onToast(r.message ?? (r.ok ? 'Pronto' : 'Falhou')); onReload(); } finally { setBusy(null); }
  };
  const listButtons = (id: string) => info.linked.includes(id)
    ? <button disabled={!!busy} onClick={() => run(id, () => api().accountGamesRefresh(id))}><RefreshCw size={14} /> Atualizar lista</button>
    : <button disabled={!!busy} onClick={() => run('login', () => api().accountGamesLogin())}><LogIn size={14} /> Ler lista pela loja</button>;

  return (
    <div className="page-body">
      <section className="panel">
        <p className="muted">
          A <b>Steam do launcher</b> é separada da sua Steam principal e guarda só as contas compradas. Ao jogar um jogo delas, o launcher
          fecha a principal, abre a do launcher na conta certa (offline, ou online para renovar o Denuvo) e devolve tudo como estava no fim.
        </p>
        <div className="kv"><span>Steam do launcher</span><b>{st.ownPrepared ? (st.ownBootstrapped ? 'pronta' : 'preparada (termina de baixar na primeira abertura)') : 'ainda não preparada'}</b></div>
        {st.busy && <div className="busy">● Em uso agora: {st.busy.kind === 'login' ? 'tela de login' : `jogo ${st.busy.offline ? 'offline' : 'online'}`}</div>}
        <div className="row">
          <button className="primary" disabled={!!busy || !!st.busy} onClick={() => run('steamlogin', async () => {
            const r = await api().openSteamLogin();
            return { ok: r.ok, message: r.ok ? 'Steam do launcher aberta. Entre na conta, marque "Lembrar de mim" e depois feche a Steam (Steam → Sair).' : r.message };
          })}>+ Adicionar conta à Steam do launcher</button>
          <button disabled={!!busy} onClick={() => run('login', () => api().accountGamesLogin())}><LogIn size={14} /> Ler a lista de jogos de uma conta</button>
        </div>
        <p className="muted small">"Ler a lista" abre a loja da Steam numa janela do launcher: entre na conta e o launcher lê todos os jogos dela. O login fica guardado para atualizar depois.</p>
      </section>

      <section className="panel">
        <h2>Contas na Steam do launcher ({own.length})</h2>
        {!own.length && <p className="muted">Nenhuma ainda.</p>}
        {own.map((a) => (
          <div key={a.steamId64} className="account-row wide">
            <div><b>{a.personaName || a.accountName}</b> <span className="muted">{a.accountName}</span></div>
            <span className="muted">{info.counts[a.steamId64] ?? 0} jogos na lista</span>
            <div className="row">
              {listButtons(a.steamId64)}
              <button disabled={!!st.busy} onClick={async () => setSt(await api().removeSteamAccount(a.steamId64))}>Remover</button>
            </div>
          </div>
        ))}
      </section>

      {pending.length > 0 && (
        <section className="panel">
          <h2>Contas que ainda estão só na Steam principal ({pending.length})</h2>
          <p className="muted">Adicione à Steam do launcher para a troca automática. Depois, se quiser, tire da Steam principal.</p>
          {pending.map((a) => (
            <div key={a.steamId64} className="account-row wide">
              <div><b>{a.personaName || a.accountName}</b> <span className="muted">{a.accountName}</span></div>
              <span className="muted">{info.counts[a.steamId64] ?? 0} jogos na lista</span>
              <div className="row">{listButtons(a.steamId64)}</div>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}
