import { useEffect, useState } from 'react';
import type { SteamStatus } from '@shared/types';
import { api } from './format';

/** Pergunta uma vez qual é a conta principal da Steam (só as horas da Steam dela contam). */
export function MainAccountModal({ onDone }: { onDone: () => void }) {
  const [st, setSt] = useState<SteamStatus | null>(null);
  const [pick, setPick] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void api().steamStatus().then((s) => {
      setSt(s);
      setPick(s.accounts.find((a) => a.isMainAccount)?.steamId64 ?? s.accounts[0]?.steamId64 ?? '');
    });
  }, []);

  if (!st || st.mainChosen || !st.accounts.length) return null;
  return (
    <div className="modal-bg">
      <div className="modal">
        <h2>Qual é a sua conta principal da Steam?</h2>
        <p className="muted">
          Só as horas que a Steam mostra nessa conta entram no tempo de jogo. Nas contas compradas, a Steam mostra as horas
          do dono anterior, então nelas ficam só as horas do Playnite e o que você jogar daqui pra frente.
        </p>
        <div className="account-pick">
          {st.accounts.map((a) => (
            <label key={a.steamId64} className="check">
              <input type="radio" name="principal" checked={pick === a.steamId64} onChange={() => setPick(a.steamId64)} />
              <b>{a.personaName || a.accountName}</b> <span className="muted">{a.accountName}</span>
            </label>
          ))}
        </div>
        <div className="row" style={{ marginTop: 14 }}>
          <button className="primary" disabled={!pick || saving} onClick={async () => {
            setSaving(true);
            try {
              // fecha a janela com o estado novo (antes ela continuava aberta depois de confirmar)
              setSt(await api().setMainSteamAccount(pick));
              onDone();
            } finally { setSaving(false); }
          }}>{saving ? 'Salvando…' : 'Confirmar'}</button>
        </div>
      </div>
    </div>
  );
}
