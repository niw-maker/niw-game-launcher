import { useCallback, useEffect, useState } from 'react';
import type { Game, SaveInfo } from '@shared/types';
import { api } from './format';

function bytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 ** 2).toFixed(1).replace('.', ',')} MB`;
}

export function SavesPanel({ game, onToast }: { game: Game; onToast: (t: string) => void }) {
  const [info, setInfo] = useState<SaveInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);

  const load = useCallback(async (remote = true) => setInfo(await api().saveInfo(game.id, remote)), [game.id]);

  useEffect(() => {
    void load(false).then(() => load(true));
    return api().onEvent((e) => { if (e.type === 'saves-changed' && e.gameId === game.id) void load(true); });
  }, [load, game.id]);

  if (!info) return <div className="muted">Procurando os saves…</div>;
  const versions = showAll ? info.versions : info.versions.slice(0, 6);

  return (
    <div className="saves">
      <div className="saves-head">
        <div>
          {info.fileCount > 0 || info.registry.length > 0
            ? <span>{info.fileCount} {info.fileCount === 1 ? 'arquivo' : 'arquivos'} ({bytes(info.totalBytes)}){info.registry.length ? ` + ${info.registry.length} chave(s) do registro` : ''}</span>
            : <span className="warn">Save não encontrado. Se souber onde fica, adicione a pasta.</span>}
          <div className="muted small">
            Nuvem: {info.remotesConfigured.length ? info.remotesConfigured.join(' + ') : 'nenhum destino configurado (Configurações → Nuvem)'}
            {info.pendingUpload && ' · envio pendente'}
          </div>
        </div>
        <div className="row">
          <button disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              const r = await api().backupNow(game.id);
              onToast(r.status === 'sem-save' ? 'Nenhum save encontrado para este jogo' : r.errors.length ? `Backup feito; envio falhou: ${r.errors[0]}` : r.status === 'sem-mudanca' ? 'O save não mudou desde o último backup (conferido na nuvem)' : 'Backup feito e enviado');
              await load(true);
            } finally { setBusy(false); }
          }}>{busy ? 'Salvando…' : 'Fazer backup agora'}</button>
          <button onClick={async () => { const r = await api().addSavePath(game.id); if (r) setInfo(r); }}>+ Pasta de save</button>
        </div>
      </div>

      {(info.locations.length > 0 || info.manualPaths.length > 0) && (
        <div className="save-locs">
          {info.locations.map((l) => <div key={l} className="path">{l}</div>)}
          {info.manualPaths.filter((m) => !info.locations.includes(m)).map((m) => <div key={m} className="path muted">{m} (vazia)</div>)}
          {info.manualPaths.map((m) => (
            <button key={'x' + m} className="link" onClick={async () => setInfo(await api().removeSavePath(game.id, m))}>remover {m.split('\\').pop()}</button>
          ))}
        </div>
      )}

      {info.remoteErrors.map((e) => <div key={e} className="warn small">{e}</div>)}

      {info.versions.length > 0 && (
        <div className="versions">
          {versions.map((v) => (
            <div key={v.name} className="version">
              <span>{new Date(v.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}{/_antes/.test(v.name) ? ' (cópia de segurança)' : /_ludusavi/.test(v.name) ? ' (do Ludusavi)' : ''}</span>
              <span className="muted">{bytes(v.size)}</span>
              <span className="muted">{[v.local ? 'PC' : null, ...v.remotes].filter(Boolean).join(' · ')}</span>
              <button disabled={busy || game.running} onClick={async () => {
                if (!window.confirm('Restaurar esta versão? O save atual é guardado antes, como cópia de segurança.')) return;
                setBusy(true);
                try {
                  const r = await api().restoreSave(game.id, v.name);
                  onToast(r.ok ? 'Save restaurado' : r.message ?? 'Falhou');
                  await load(true);
                } finally { setBusy(false); }
              }}>Restaurar</button>
            </div>
          ))}
          {info.versions.length > 6 && <button className="link" onClick={() => setShowAll((v) => !v)}>{showAll ? 'mostrar menos' : `ver todas (${info.versions.length})`}</button>}
        </div>
      )}
    </div>
  );
}
