import { useEffect, useState } from 'react';
import type { DebridInfo } from '@shared/types';
import { api } from './format';

const SERVICES = [
  { id: 'realdebrid' as const, name: 'Real-Debrid', tokenUrl: 'https://real-debrid.com/apitoken', hint: 'Pegue o token em real-debrid.com/apitoken' },
  { id: 'torbox' as const, name: 'TorBox', tokenUrl: 'https://torbox.app/settings', hint: 'Pegue a "API Key" em torbox.app/settings' },
];

export function DebridSettings({ onToast }: { onToast: (t: string) => void }) {
  const [st, setSt] = useState<Record<string, DebridInfo> | null>(null);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => { void api().debridStatus().then((s) => setSt(s)); }, []);

  return (
    <section>
      <h2>Real-Debrid e TorBox</h2>
      <p className="muted">
        Com uma conta paga, o serviço baixa o torrent ou o link do site nos servidores dele e o launcher puxa o arquivo pronto,
        na velocidade máxima da sua internet. Depois de conectar, cada opção da loja ganha um botão do serviço.
      </p>
      {SERVICES.map((s) => {
        const info = st?.[s.id];
        return (
          <div key={s.id} className="cloud-card">
            <div className="cloud-title">{s.name}</div>
            {info?.configured ? (
              <>
                <div>
                  {info.ok ? <>✔ Conectado{info.user ? ` como ${info.user}` : ''}{info.premium === false ? ' (conta grátis: o serviço pode recusar downloads)' : ''}
                    {info.expires ? ` · premium até ${new Date(info.expires).toLocaleDateString('pt-BR')}` : ''}</>
                    : <span className="warn">Token salvo, mas o serviço respondeu: {info.error}</span>}
                </div>
                <div className="row"><button onClick={async () => { const r = await api().setDebridToken(s.id, null); setSt((x) => ({ ...x, [s.id]: r })); }}>Desconectar</button></div>
              </>
            ) : (
              <>
                <p className="muted small">{s.hint} (<a href={s.tokenUrl} target="_blank" rel="noreferrer">abrir</a>) e cole aqui:</p>
                <div className="row">
                  <input className="grow" type="password" placeholder="token da conta" value={tokens[s.id] ?? ''} onChange={(e) => setTokens((t) => ({ ...t, [s.id]: e.target.value }))} />
                  <button className="primary" disabled={!tokens[s.id] || busy === s.id} onClick={async () => {
                    setBusy(s.id);
                    try {
                      const r = await api().setDebridToken(s.id, tokens[s.id]);
                      setSt((x) => ({ ...x, [s.id]: r }));
                      onToast(r.ok ? `${s.name} conectado` : `${s.name}: ${r.error}`);
                      if (r.ok) setTokens((t) => ({ ...t, [s.id]: '' }));
                    } finally { setBusy(null); }
                  }}>{busy === s.id ? 'Conferindo…' : 'Conectar'}</button>
                </div>
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
