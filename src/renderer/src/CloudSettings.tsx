import { useEffect, useState } from 'react';
import type { CloudStatus } from '@shared/types';
import { api } from './format';
import { LudusaviCard } from './LudusaviCard';

export function CloudSettings({ onToast }: { onToast: (t: string) => void }) {
  const [st, setSt] = useState<CloudStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    void api().cloudStatus().then(setSt);
    // andamento do download automático do rclone
    return api().onEvent((e) => { if (e.type === 'deps') void api().cloudStatus().then(setSt); });
  }, []);
  if (!st) return null;

  const act = async (label: string, fn: () => Promise<{ ok: boolean; message?: string; status: CloudStatus }>) => {
    setBusy(label);
    try {
      const r = await fn();
      setSt(r.status);
      onToast(r.message ?? (r.ok ? 'Pronto' : 'Não deu certo'));
    } finally { setBusy(null); }
  };

  return (
    <section>
      <h2>Saves na nuvem</h2>
      <p className="muted">O save de cada jogo é guardado sozinho quando você fecha o jogo e trazido de volta quando você abre pelo launcher.</p>

      <div className="cloud-card">
        <div className="cloud-title">🗄️ Servidor (pasta de rede)</div>
        {st.folder.path ? (
          <>
            <div className="path">{st.folder.path}</div>
            <div className="row">
              <button disabled={!!busy} onClick={() => act('pasta', () => api().testRemote('pasta'))}>{busy === 'pasta' ? 'Testando…' : 'Testar'}</button>
              <button onClick={async () => setSt(await api().setCloudFolder(''))}>Trocar pasta</button>
              <button onClick={async () => setSt(await api().setCloudFolder(null))}>Desligar</button>
            </div>
          </>
        ) : (
          <>
            <p className="muted small">Escolha uma pasta como você acessa no Windows, por exemplo <code>\\niwzinn.local\AppData</code>.</p>
            <div className="row">
              {st.folder.suggested && <button className="primary" onClick={async () => setSt(await api().setCloudFolder(st.folder.suggested))}>Usar o servidor niwzinn</button>}
              <button onClick={async () => setSt(await api().setCloudFolder(''))}>Escolher pasta…</button>
            </div>
          </>
        )}
      </div>

      <LudusaviCard onToast={onToast} />

      <div className="cloud-card">
        <div className="cloud-title">☁️ Google Drive</div>
        {st.drive.connected ? (
          <>
            <div>✔ Conectado. Os saves ficam em <b>NiwGameLauncher/saves</b> no seu Drive.</div>
            <div className="row">
              <button disabled={!!busy} onClick={() => act('drive', () => api().testRemote('gdrive'))}>{busy === 'drive' ? 'Testando…' : 'Testar'}</button>
              <button onClick={async () => setSt(await api().driveLogout())}>Desconectar</button>
            </div>
          </>
        ) : !st.drive.rcloneFound ? (
          <div className="small">
            {st.deps.rclone.state === 'baixando' && <span>Baixando o rclone (ferramenta que conecta ao Google Drive)… {st.deps.rclone.progress ?? 0}%</span>}
            {st.deps.rclone.state === 'verificando' && <span className="muted">Conferindo as ferramentas do launcher…</span>}
            {st.deps.rclone.state === 'erro' && (
              <span className="warn">Não consegui baixar o rclone: {st.deps.rclone.error}{' '}
                <button className="link" onClick={async () => setSt(await api().depsRetry())}>tentar de novo</button>
              </span>
            )}
          </div>
        ) : (
          <div className="row">
            {st.drive.ludusaviLoginFound && (
              <button className="primary" disabled={!!busy} onClick={() => act('ludusavi', () => api().driveUseLudusavi())}>{busy === 'ludusavi' ? 'Conectando…' : 'Usar o login do Ludusavi'}</button>
            )}
            <button disabled={!!busy} onClick={() => act('login', () => api().driveLogin())}>{busy === 'login' ? 'Esperando o login no navegador…' : 'Entrar com o Google'}</button>
          </div>
        )}
      </div>
    </section>
  );
}
