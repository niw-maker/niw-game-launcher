import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SteamOwnedGame, SteamStatus } from '@shared/types';
import { api, formatHours } from './format';

type Tab = 'principal' | 'contas';

export function SteamPage({ onToast, onOpenGame }: { onToast: (t: string) => void; onOpenGame: (id: number) => void }) {
  const [tab, setTab] = useState<Tab>('principal');
  const [st, setSt] = useState<SteamStatus | null>(null);
  const [owned, setOwned] = useState<SteamOwnedGame[]>([]);
  const [filter, setFilter] = useState<'todos' | 'instalados' | 'nao'>('todos');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    setSt(await api().steamStatus());
    setOwned(await api().steamOwned());
  }, []);

  useEffect(() => {
    void reload();
    return api().onEvent((e) => { if (e.type === 'steam-changed' || e.type === 'library-changed') void reload(); });
  }, [reload]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return owned.filter((g) => (filter === 'todos' || (filter === 'instalados') === g.installed) && (!q || g.name.toLowerCase().includes(q)));
  }, [owned, filter, query]);

  if (!st) return null;
  const own = st.accounts.filter((a) => a.inOwnSteam);
  const pending = st.accounts.filter((a) => !a.inOwnSteam && !a.isMainAccount);
  const main = st.accounts.find((a) => a.isMainAccount);

  const login = async () => {
    setBusy(true);
    try {
      const r = await api().openSteamLogin();
      onToast(r.ok ? 'Steam do launcher aberta. Entre na conta, marque "Lembrar de mim" e depois feche a Steam (Steam → Sair).' : r.message ?? 'Não consegui abrir');
      await reload();
    } finally { setBusy(false); }
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Steam</h1>
        <div className="tabs">
          <button className={tab === 'principal' ? 'on' : ''} onClick={() => setTab('principal')}>Steam principal</button>
          <button className={tab === 'contas' ? 'on' : ''} onClick={() => setTab('contas')}>Contas do launcher ({own.length})</button>
        </div>
      </header>

      {tab === 'principal' && (
        <div className="page-body">
          <section className="panel">
            <div className="kv"><span>Conta principal</span>
              <select value={main?.steamId64 ?? ''} onChange={async (e) => setSt(await api().setMainSteamAccount(e.target.value))}>
                {!main && <option value="">(escolha)</option>}
                {st.accounts.map((a) => <option key={a.steamId64} value={a.steamId64}>{(a.personaName || a.accountName) + ' (' + a.accountName + ')'}</option>)}
              </select>
            </div>
            <div className="kv"><span>Pasta</span><b>{st.mainSteamPath ?? 'não encontrada'}</b></div>
            <p className="muted small">
              Aqui ficam os jogos da sua conta (e os do compartilhamento familiar). "Instalar" pede para a sua Steam baixar o jogo em
              segundo plano; quando terminar, ele aparece sozinho na biblioteca. Só as horas da Steam desta conta contam no tempo de jogo.
            </p>
          </section>

          <div className="toolbar-inline">
            <input className="search" placeholder={`Buscar entre ${owned.length} jogos…`} value={query} onChange={(e) => setQuery(e.target.value)} />
            <div className="tabs">
              <button className={filter === 'todos' ? 'on' : ''} onClick={() => setFilter('todos')}>Todos</button>
              <button className={filter === 'instalados' ? 'on' : ''} onClick={() => setFilter('instalados')}>Instalados ({owned.filter((g) => g.installed).length})</button>
              <button className={filter === 'nao' ? 'on' : ''} onClick={() => setFilter('nao')}>Não instalados</button>
            </div>
          </div>
          {!owned.length && <p className="muted">A lista vem do Playnite. Use Configurações → Importar do Playnite.</p>}
          <div className="owned-grid">
            {visible.slice(0, 300).map((g) => (
              <div key={g.appId} className="owned-card">
                <img src={`https://cdn.akamai.steamstatic.com/steam/apps/${g.appId}/header.jpg`} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} />
                <div className="owned-info">
                  <b title={g.name}>{g.name}</b>
                  <span className="muted small">{g.family ? 'compartilhamento familiar · ' : ''}{g.playtimeSeconds ? formatHours(g.playtimeSeconds) : 'nunca jogado'}</span>
                </div>
                {g.installed && g.gameId
                  ? <button onClick={() => onOpenGame(g.gameId!)}>Abrir</button>
                  : <button className="primary" onClick={async () => { await api().steamInstall(g.appId); onToast(`Pedido enviado à Steam: ${g.name}`); }}>Instalar</button>}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'contas' && (
        <div className="page-body">
          <section className="panel">
            <p className="muted">
              O launcher tem uma <b>Steam própria</b>, separada da sua Steam principal, só com as contas compradas. Ao jogar um jogo
              dessas contas, ele fecha a Steam principal, abre a do launcher na conta dona do jogo (offline, ou online para renovar o
              Denuvo) e, quando o jogo fecha, devolve tudo como estava. Os jogos não são baixados de novo: as duas usam as mesmas pastas.
            </p>
            <div className="kv"><span>Steam do launcher</span><b>{st.ownPrepared ? (st.ownBootstrapped ? 'pronta' : 'preparada (termina de baixar na primeira abertura)') : 'ainda não preparada'}</b></div>
            {st.busy && <div className="busy">● Em uso agora: {st.busy.kind === 'login' ? 'tela de login' : `jogo ${st.busy.offline ? 'offline' : 'online'}`}</div>}
            <div className="row">
              <button className="primary" disabled={busy || !!st.busy} onClick={login}>+ Adicionar conta</button>
            </div>
          </section>

          <section className="panel">
            <h2>Contas na Steam do launcher ({own.length})</h2>
            {!own.length && <p className="muted">Nenhuma ainda. Use "Adicionar conta" para entrar em cada conta comprada uma vez.</p>}
            {own.map((a) => (
              <div key={a.steamId64} className="account-row">
                <div><b>{a.personaName || a.accountName}</b> <span className="muted">{a.accountName}</span></div>
                <span className="muted">{a.games} jogos instalados</span>
                <button disabled={!!st.busy} onClick={async () => setSt(await api().removeSteamAccount(a.steamId64))}>Remover</button>
              </div>
            ))}
          </section>

          {pending.length > 0 && (
            <section className="panel">
              <h2>Contas que ainda estão só na Steam principal ({pending.length})</h2>
              <p className="muted">Adicione estas contas à Steam do launcher. Depois, se quiser, pode tirá-las da Steam principal.</p>
              {pending.map((a) => (
                <div key={a.steamId64} className="account-row">
                  <div><b>{a.personaName || a.accountName}</b> <span className="muted">{a.accountName}</span></div>
                  <span className="muted">{a.games} jogos instalados</span>
                </div>
              ))}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
