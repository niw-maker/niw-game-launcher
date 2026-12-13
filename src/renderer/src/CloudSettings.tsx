import { useEffect, useState } from 'react';
import type { CloudStatus } from '@shared/types';
import { api } from './format';

export function CloudSettings({ onToast }: { onToast: (t: string) => void }) {
  const [st, setSt] = useState<CloudStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => { void api().cloudStatus().then(setSt); }, []);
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

      <div className="cloud-card">
        <div className="cloud-title">🗂️ Saves antigos do Ludusavi</div>
        <p className="muted small">Os backups que o Ludusavi fez (na pasta dele ou no Drive) viram versões de cada jogo aqui no launcher: dá para restaurar pela tela do jogo e eles vão para a nuvem do launcher. O Ludusavi não é alterado.</p>
        <div className="row">
          <button disabled={!!busy} onClick={async () => { setBusy('ludu'); try { const r = await api().importLudusavi(); onToast(r.message ?? (r.ok ? 'Pronto' : 'Falhou')); } finally { setBusy(null); } }}>{busy === 'ludu' ? 'Trazendo…' : 'Trazer saves do Ludusavi'}</button>
        </div>
      </div>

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
          <p className="warn small">O launcher não achou o rclone, que faz o login no Drive.</p>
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
