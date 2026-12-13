// Cartão "Saves antigos do Ludusavi": botão, andamento ao vivo e resumo de onde cada save ficou.
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import type { LudusaviStatus } from '@shared/types';
import { api } from './format';

export function LudusaviCard({ onToast }: { onToast: (t: string) => void }) {
  const [st, setSt] = useState<LudusaviStatus | null>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(async () => setSt(await api().ludusaviStatus()), []);
  useEffect(() => {
    void load();
    return api().onEvent((e) => { if (e.type === 'ludusavi') void load(); });
  }, [load]);

  const p = st?.progress;
  const r = st?.result;
  const pct = p && p.total ? Math.round(((p.index - (p.step.startsWith('enviando') ? 0.5 : 1)) / p.total) * 100) : 0;
  const allOk = r && r.items.every((i) => !i.errors.length);

  return (
    <div className="cloud-card">
      <div className="cloud-title">🗂️ Saves antigos do Ludusavi</div>
      <p className="muted small">Os backups que o Ludusavi fez viram versões de cada jogo aqui no launcher: dá para restaurar pela tela do jogo e eles vão para a nuvem do launcher. O Ludusavi não é alterado.</p>
      <div className="row">
        <button disabled={!!st?.running} onClick={async () => {
          setOpen(true);
          const res = await api().importLudusavi();
          onToast(res.message ?? (res.ok ? 'Pronto' : 'Falhou'));
          void load();
        }}>{st?.running ? <><Loader2 size={15} className="spin" /> Trazendo…</> : 'Trazer saves do Ludusavi'}</button>
      </div>

      {st?.running && (
        <div className="progress-box">
          <div className="bar-track"><div className="bar-fill" style={{ width: `${Math.max(3, pct)}%` }} /></div>
          <div className="small">
            {p ? (p.total ? <>Jogo <b>{p.index} de {p.total}</b>: {p.game} — {p.step}…</> : <>{p.step}…</>) : 'Começando…'}
          </div>
          <div className="muted small">O envio para o Google Drive é mais lento (um arquivo por vez). Pode continuar usando o launcher.</div>
        </div>
      )}

      {st?.error && <div className="warn small"><AlertTriangle size={14} /> Não deu certo: {st.error}</div>}

      {r?.note && !st?.running && <div className="muted small">{r.note}</div>}

      {r && !r.note && !st?.running && (
        <div className="progress-box">
          <div className={allOk ? 'ok-text' : 'warn'}>
            {allOk ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}{' '}
            <b>{r.items.length} jogos</b> com save do Ludusavi · {r.imported.length} trazidos agora · {r.already} já estavam
            {allOk ? ' · tudo guardado' : ` · ${r.items.filter((i) => i.errors.length).length} com envio pendente (tenta de novo sozinho)`}
          </div>
          <button className="link" onClick={() => setOpen((v) => !v)}>{open ? 'esconder detalhes' : 'ver onde cada save ficou'}</button>
          {open && (
            <div className="ludu-table">
              {r.items.map((i) => (
                <div key={i.backup} className="ludu-row">
                  <span title={i.backup}>{i.game}</span>
                  <span className="muted">{i.status}</span>
                  <span>{i.places.map((pl) => <span key={pl} className="place">{pl}</span>)}</span>
                  {i.errors.length > 0 && <span className="warn small">{i.errors.join(' · ')}</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
