import { useEffect, useState } from 'react';
import type { CloudStatus } from '@shared/types';
import { api } from './format';

export function CloudSettings({ onToast }: { onToast: (t: string) => void }) {
  const [st, setSt] = useState<CloudStatus | null>(null);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => { void api().cloudStatus().then(setSt); }, []);
  if (!st) return null;

  const test = async (id: 'niwzinn' | 'gdrive') => {
    setBusy(id);
    try { const r = await api().testRemote(id); onToast(r.message); } finally { setBusy(null); }
  };

  return (
    <>
      <section>
        <h2>Nuvem: servidor niwzinn</h2>
        <p className="muted">Os saves vão por SFTP para o seu servidor, com uma chave própria do launcher (sem senha guardada).</p>
        <label className="check"><input type="checkbox" checked={st.sftp.enabled} onChange={async (e) => setSt(await api().setCloud({ sftpEnabled: e.target.checked }))} /> Enviar saves para o servidor</label>
        <div className="grid2">
          <label>Servidor<input defaultValue={st.sftp.host} onBlur={async (e) => setSt(await api().setCloud({ sftpHost: e.target.value.trim() }))} /></label>
          <label>Usuário<input defaultValue={st.sftp.user} onBlur={async (e) => setSt(await api().setCloud({ sftpUser: e.target.value.trim() }))} /></label>
          <label>Pasta no servidor<input defaultValue={st.sftp.dir} onBlur={async (e) => setSt(await api().setCloud({ sftpDir: e.target.value.trim() }))} /></label>
        </div>
        <label>Chave pública do launcher (precisa estar em ~/.ssh/authorized_keys no servidor)
          <textarea readOnly value={st.sftp.publicKey} rows={2} onFocus={(e) => e.currentTarget.select()} />
        </label>
        <div className="row">
          <button onClick={() => {
            const cmd = `ssh ${st.sftp.user}@${st.sftp.host} "mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo '${st.sftp.publicKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys"`;
            void navigator.clipboard.writeText(cmd);
            onToast('Comando copiado. Cole no PowerShell e digite a senha do servidor uma vez.');
          }}>Copiar comando para autorizar a chave</button>
          <button disabled={!!busy} onClick={() => test('niwzinn')}>{busy === 'niwzinn' ? 'Testando…' : 'Testar conexão'}</button>
        </div>
      </section>

      <section>
        <h2>Nuvem: Google Drive</h2>
        {st.drive.connected ? (
          <>
            <p>✔ Conectado. Os saves ficam em <b>NiwGameLauncher/saves</b> no seu Drive.</p>
            <div className="row">
              <button disabled={!!busy} onClick={() => test('gdrive')}>{busy === 'gdrive' ? 'Testando…' : 'Testar'}</button>
              <button onClick={async () => setSt(await api().disconnectDrive())}>Desconectar</button>
            </div>
          </>
        ) : (
          <>
            <p className="muted">
              Para o launcher acessar o seu Drive, é preciso um "cliente OAuth" seu no Google (uma vez só, grátis):
            </p>
            <ol className="muted steps">
              <li>Abra <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">console.cloud.google.com</a> e crie um projeto (ex.: "Niw Launcher").</li>
              <li>Em <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noreferrer">APIs → Google Drive API</a>, clique em <b>Ativar</b>.</li>
              <li>Em <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a>: configure com tipo <b>Externo</b>, seu e-mail, e depois em <b>Público-alvo</b> clique em <b>Publicar app</b> (assim o login não expira em 7 dias).</li>
              <li>Em <a href="https://console.cloud.google.com/auth/clients" target="_blank" rel="noreferrer">Clientes</a> → <b>Criar cliente</b> → tipo <b>App para computador</b>. Copie o ID e a chave secreta para cá.</li>
            </ol>
            <div className="grid2">
              <label>ID do cliente<input defaultValue={st.drive.clientId} placeholder="....apps.googleusercontent.com" onBlur={async (e) => setSt(await api().setCloud({ googleClientId: e.target.value.trim() }))} /></label>
              <label>Chave secreta do cliente<input type="password" value={secret} placeholder={st.drive.hasSecret ? '(guardada)' : ''} onChange={(e) => setSecret(e.target.value)} onBlur={async () => { if (secret) { setSt(await api().setCloud({ googleClientSecret: secret.trim() })); setSecret(''); } }} /></label>
            </div>
            <button className="primary" disabled={!!busy || !st.drive.clientId || !st.drive.hasSecret} onClick={async () => {
              setBusy('auth');
              try {
                const r = await api().connectDrive();
                onToast(r.ok ? 'Google Drive conectado' : r.message ?? 'Falhou');
                setSt(await api().cloudStatus());
              } finally { setBusy(null); }
            }}>{busy === 'auth' ? 'Esperando o login no navegador…' : 'Conectar ao Google Drive'}</button>
            <p className="muted small">Na hora do login, o Google mostra o aviso "o Google não verificou este app" (o app é seu): clique em Avançado → Acessar. O launcher só vê os arquivos que ele mesmo criou.</p>
          </>
        )}
      </section>

      <section>
        <h2>Backup de todos os jogos</h2>
        <p className="muted">O backup é automático depois de cada sessão (mesmo com o jogo aberto por fora). Aqui dá para fazer de todos agora.</p>
        <button disabled={!!busy} onClick={async () => {
          setBusy('all');
          try {
            const r = await api().backupAll();
            onToast(`Backup: ${r.done} jogos com save, ${r.withoutSave} sem save encontrado${r.errors ? `, ${r.errors} com erro de envio` : ''}`);
          } finally { setBusy(null); }
        }}>{busy === 'all' ? 'Fazendo backup…' : 'Fazer backup de todos'}</button>
      </section>
    </>
  );
}
