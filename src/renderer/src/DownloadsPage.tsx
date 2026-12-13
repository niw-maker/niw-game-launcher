// Página de Downloads (botão fixo embaixo, na barra lateral, como nos outros launchers de jogos).
import { useCallback, useEffect, useState } from 'react';
import type { DownloadItem } from '@shared/types';
import { api } from './format';
import { bytes, eta } from './StorePage';

export const ACTIVE_STATUS = ['baixando', 'na fila', 'preparando', 'extraindo', 'verificando'];

export function DownloadsPage({ onToast }: { onToast: (t: string) => void }) {
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [dlDir, setDlDir] = useState('');
  const [dirChoices, setDirChoices] = useState<string[]>([]);
  const loadDownloads = useCallback(async () => setDownloads(await api().downloads()), []);

  useEffect(() => {
    void loadDownloads();
    void api().downloadDirChoices().then((c) => { setDlDir(c.current); setDirChoices(c.folders); });
    const off = api().onEvent((e) => { if (e.type === 'downloads-changed') void loadDownloads(); });
    const iv = window.setInterval(() => void loadDownloads(), 1500);
    return () => { off(); window.clearInterval(iv); };
  }, [loadDownloads]);

  return (
    <div className="store">
      <header className="page-head pad-head"><h1>Downloads</h1></header>
      <div className="store-body">
        <div className="row dl-dir">
          <span className="muted">Baixar em:</span>
          <select value={dlDir} onChange={async (e) => {
            if (e.target.value === '__outra') await api().setDownloadsDir(); else await api().setDownloadsDirTo(e.target.value);
            const c = await api().downloadDirChoices();
            setDlDir(c.current);
            setDirChoices(c.folders);
          }}>
            {[...new Set([dlDir, ...dirChoices])].map((d) => <option key={d} value={d}>{d}</option>)}
            <option value="__outra">Outra pasta (passa a detectar repacks também)…</option>
          </select>
        </div>
        <p className="muted small">A loja baixa sempre numa das pastas que detectam repacks (Configurações → Pastas vigiadas), então o jogo aparece sozinho na biblioteca quando termina ou depois de instalar.</p>
        {!downloads.length && <div className="empty">Nenhum download.</div>}
        {downloads.map((d) => {
          const pct = d.total ? Math.min(100, (d.done / d.total) * 100) : 0;
          const act = async (a: Parameters<ReturnType<typeof api>['downloadAction']>[1]) => {
            const r = await api().downloadAction(d.id, a);
            if (r.message) onToast(r.message);
            void loadDownloads();
          };
          return (
            <div key={d.id} className="download">
              <div className="grow">
                <div><b>{d.title}</b></div>
                <div className="bar-track"><div className={`bar-fill ${d.status === 'erro' ? 'err' : ''}`} style={{ width: `${d.status === 'concluído' ? 100 : pct}%` }} /></div>
                <div className="muted small">
                  {d.note ? `${d.note} · ` : ''}{d.status}{d.status === 'baixando' ? ` · ${bytes(d.done)} de ${bytes(d.total)} · ${bytes(d.speed)}/s · falta ${eta(d)}` : d.total ? ` · ${bytes(d.total)}` : ''} · {d.source}
                </div>
                {d.error && <div className="warn small">{d.error}</div>}
              </div>
              <div className="dl-actions">
                {d.status === 'baixando' && <button onClick={() => act('pausar')}>Pausar</button>}
                {(d.status === 'pausado' || d.status === 'erro') && <button onClick={() => act('continuar')}>Continuar</button>}
                {d.status === 'concluído' && <button className="primary" onClick={() => act('instalar')}>Instalar</button>}
                {d.file && <button onClick={() => act('pasta')}>Abrir pasta</button>}
                <button onClick={() => act('remover')} title="Tira da lista e mantém os arquivos">Tirar da lista</button>
                <button className="danger" onClick={() => { if (window.confirm('Apagar os arquivos baixados?')) void act('apagar'); }}>Apagar</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
