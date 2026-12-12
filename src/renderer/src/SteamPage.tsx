import { useCallback, useEffect, useState } from 'react';
import type { SteamStatus } from '@shared/types';
import { api } from './format';

export function SteamPage({ onToast }: { onToast: (t: string) => void }) {
  const [st, setSt] = useState<SteamStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => setSt(await api().steamStatus()), []);

  useEffect(() => {
    void reload();
    const off = api().onEvent((e) => { if (e.type === 'steam-changed') void reload(); });
    return off;
  }, [reload]);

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
    <div className="settings">
      <h1>Contas Steam</h1>

      <section>
        <h2>Como funciona</h2>
        <p className="muted">
          O launcher tem uma <b>Steam própria</b>, separada da sua Steam principal, só com as contas extras.
          Ao jogar um jogo de outra conta, ele fecha a Steam principal, abre a do launcher na conta dona do jogo
          (offline, ou online para renovar o Denuvo) e, quando o jogo fecha, devolve tudo como estava.
          Os jogos não são baixados de novo: as duas Steams usam as mesmas pastas.
        </p>
        <div className="kv"><span>Steam principal</span><b>{st.mainSteamPath ?? 'não encontrada'}</b></div>
        <div className="kv"><span>Conta principal</span>
          <select value={main?.steamId64 ?? ''} onChange={async (e) => setSt(await api().setMainSteamAccount(e.target.value))}>
            {!main && <option value="">(escolha)</option>}
            {st.accounts.map((a) => <option key={a.steamId64} value={a.steamId64}>{(a.personaName || a.accountName) + ' (' + a.accountName + ')'}</option>)}
          </select>
        </div>
        <p className="muted small">Só as horas da Steam da conta principal contam. Nas outras contas valem as horas do Playnite e o que você jogar pelo launcher.</p>
        <div className="kv"><span>Steam do launcher</span><b>{st.ownPrepared ? (st.ownBootstrapped ? 'pronta' : 'preparada (termina de baixar na primeira abertura)') : 'ainda não preparada'}</b></div>
        {st.busy && <div className="busy">● Em uso agora: {st.busy.kind === 'login' ? 'tela de login' : `jogo ${st.busy.offline ? 'offline' : 'online'}`}</div>}
        <div className="row">
          <button className="primary" disabled={busy || !!st.busy} onClick={login}>+ Adicionar conta</button>
        </div>
      </section>

      <section>
        <h2>Contas na Steam do launcher ({own.length})</h2>
        {!own.length && <p className="muted">Nenhuma ainda. Use "Adicionar conta" para entrar em cada conta extra uma vez.</p>}
        {own.map((a) => (
          <div key={a.steamId64} className="account-row">
            <div><b>{a.personaName || a.accountName}</b> <span className="muted">{a.accountName}</span></div>
            <span className="muted">{a.games} jogos instalados</span>
            <button disabled={!!st.busy} onClick={async () => setSt(await api().removeSteamAccount(a.steamId64))}>Remover</button>
          </div>
        ))}
      </section>

      {pending.length > 0 && (
        <section>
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
  );
}
