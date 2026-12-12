import { useEffect, useState } from 'react';
import type { UpdateInfo } from '@shared/types';
import { api } from './format';

export function UpdateSection({ onToast }: { onToast: (t: string) => void }) {
  const [version, setVersion] = useState('');
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState<'check' | 'install' | null>(null);
  const [progress, setProgress] = useState<number | null>(null);

  useEffect(() => {
    void api().appVersion().then(setVersion);
    void api().checkUpdate().then((r) => { if (r.info) setInfo(r.info); });
    return api().onEvent((e) => { if (e.type === 'update-progress' && e.progress != null) setProgress(e.progress); });
  }, []);

  const check = async () => {
    setBusy('check');
    try {
      const r = await api().checkUpdate();
      if (r.error) onToast(`Não consegui procurar atualização: ${r.error}`);
      else { setInfo(r.info!); if (!r.info!.available) onToast('Você já está na versão mais nova'); }
    } finally { setBusy(null); }
  };

  return (
    <section>
      <h2>Atualização</h2>
      <p>Versão instalada: <b>{version}</b>{info?.available ? <> · nova versão disponível: <b>{info.latest}</b></> : info ? ' · está na mais nova' : ''}</p>
      {info?.available && info.notes && <pre className="notes">{info.notes}</pre>}
      <div className="row">
        <button disabled={!!busy} onClick={check}>{busy === 'check' ? 'Procurando…' : 'Procurar atualização'}</button>
        {info?.available && (
          <button className="primary" disabled={!!busy} onClick={async () => {
            setBusy('install');
            const r = await api().installUpdate();
            if (!r.ok) { onToast(r.message ?? 'Falhou'); setBusy(null); setProgress(null); }
          }}>{busy === 'install' ? `Baixando ${progress != null ? Math.round(progress) + '%' : '…'}` : `Atualizar para ${info.latest}`}</button>
        )}
      </div>
      <p className="muted small">O launcher fecha, troca pela versão nova do GitHub e abre sozinho. Biblioteca, horas e saves são mantidos.</p>

      <h2 style={{ marginTop: 12 }}>Atalhos</h2>
      <div className="row">
        <button onClick={async () => { const r = await api().createShortcuts({ desktop: true, startMenu: true }); onToast(r.length ? 'Atalhos criados na área de trabalho e no Menu Iniciar' : 'Não consegui criar os atalhos'); }}>Criar atalhos (área de trabalho e Menu Iniciar)</button>
      </div>
    </section>
  );
}
