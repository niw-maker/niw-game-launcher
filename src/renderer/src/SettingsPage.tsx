import { useEffect, useState } from 'react';
import type { ImportResult, Settings } from '@shared/types';
import { api } from './format';
import { CloudSettings } from './CloudSettings';
import { UpdateSection } from './UpdateSection';
import { DebridSettings } from './DebridSettings';
import { NiwInputConfig, OverlayConfigUi } from './NiwInputUi';
import type { SteamStatus } from '@shared/types';

export function SettingsPage({ onToast, onChanged }: { onToast: (t: string) => void; onChanged: () => void }) {
  const [s, setS] = useState<Settings | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [defender, setDefender] = useState<string[]>([]);
  useEffect(() => { void api().defenderList().then(setDefender); }, []);

  useEffect(() => { void api().getSettings().then(setS); }, []);
  if (!s) return null;

  const save = async (patch: Partial<Settings>) => setS(await api().setSettings(patch));
  const report = (label: string, r: ImportResult) => onToast(`${label}: ${r.added} novos, ${r.updated} atualizados${r.messages.length ? ' · ' + r.messages.slice(-1)[0] : ''}`);
  const run = async (label: string, fn: () => Promise<ImportResult>) => {
    setBusy(label);
    try { report(label, await fn()); onChanged(); } catch (e) { onToast(`${label}: erro — ${String(e)}`); } finally { setBusy(null); }
  };

  return (
    <div className="settings">
      <h1>Configurações</h1>

      <UpdateSection onToast={onToast} />

      <MainAccountSection />

      <section>
        <h2>Pastas vigiadas</h2>
        <p className="muted">Cada subpasta vira um jogo. Quando você copia ou instala um jogo novo aqui, ele aparece sozinho na biblioteca.</p>
        {s.watchedFolders.map((f) => (
          <div key={f} className="folder-row">
            <span className="path">{f}</span>
            {defender.includes(f)
              ? <span className="place">exceção no Defender ✔</span>
              : <button disabled={busy === 'def' + f} title="Repacks costumam ter arquivos que o antivírus apaga por engano. O Windows vai pedir permissão de administrador." onClick={async () => {
                  setBusy('def' + f);
                  try { const r = await api().defenderAdd(f); onToast(r.message); setDefender(await api().defenderList()); } finally { setBusy(null); }
                }}>{busy === 'def' + f ? 'Esperando a permissão…' : 'Adicionar exceção no Defender'}</button>}
            <button onClick={() => save({ watchedFolders: s.watchedFolders.filter((x) => x !== f) })}>Remover</button>
          </div>
        ))}
        <button onClick={async () => { const p = await api().pickFolder(); if (p && !s.watchedFolders.includes(p)) await save({ watchedFolders: [...s.watchedFolders, p] }); }}>+ Adicionar pasta</button>
        <button disabled={!!busy} onClick={() => run('Escanear', () => api().rescan())}>Escanear agora</button>
      </section>

      <NiwInputConfig onToast={onToast} />

      <OverlayConfigUi />

      <section>
        <h2>Importar</h2>
        <p className="muted">Só lê os dados (o Playnite e a Steam não são alterados). Pode repetir quando quiser: as horas não são somadas duas vezes.</p>
        <button disabled={!!busy} onClick={() => run('Playnite', () => api().importPlaynite())}>{busy === 'Playnite' ? 'Importando…' : 'Importar do Playnite'}</button>
        <button disabled={!!busy} onClick={() => run('Horas da Steam', () => api().importSteamPlaytime())}>{busy === 'Horas da Steam' ? 'Importando…' : 'Importar horas da Steam'}</button>
        <button disabled={!!busy} onClick={async () => { setBusy('meta'); const n = await api().refreshMissingMetadata(); setBusy(null); onToast(`Metadados: ${n} jogos atualizados`); onChanged(); }}>Buscar capas que faltam</button>
      </section>

      <CloudSettings onToast={onToast} />

      <DebridSettings onToast={onToast} />

      <section>
        <h2>Iniciar com o Windows</h2>
        <label className="check"><input type="checkbox" checked={s.startWithWindows} onChange={(e) => save({ startWithWindows: e.target.checked })} /> Abrir junto com o Windows (necessário para contar as horas de jogos abertos por fora)</label>
        <label className="check"><input type="checkbox" checked={s.startMinimized} onChange={(e) => save({ startMinimized: e.target.checked })} /> Começar minimizado na bandeja</label>
        <label className="check"><input type="checkbox" checked={s.closeToTray} onChange={(e) => save({ closeToTray: e.target.checked })} /> Fechar a janela deixa o launcher na bandeja</label>
      </section>

      <section>
        <h2>Caminhos</h2>
        <label>Steam principal (vazio = detectar)
          <input value={s.steamPath ?? ''} placeholder="C:\Program Files\Steam" onChange={(e) => setS({ ...s, steamPath: e.target.value || null })} onBlur={() => save({ steamPath: s.steamPath })} />
        </label>
        <label>Pasta do Playnite (vazio = padrão)
          <input value={s.playnitePath ?? ''} placeholder="C:\Users\Lucas\Documents\meu launcher jogos\Playnite" onChange={(e) => setS({ ...s, playnitePath: e.target.value || null })} onBlur={() => save({ playnitePath: s.playnitePath })} />
        </label>
      </section>
    </div>
  );
}

function MainAccountSection() {
  const [st, setSt] = useState<SteamStatus | null>(null);
  useEffect(() => { void api().steamStatus().then(setSt); }, []);
  if (!st) return null;
  const main = st.accounts.find((a) => a.isMainAccount);
  return (
    <section>
      <h2>Conta principal da Steam</h2>
      <p className="muted">Só as horas da Steam desta conta contam no tempo de jogo; nas contas compradas valem as horas do Playnite e o que você jogar pelo launcher.</p>
      <select value={main?.steamId64 ?? ''} onChange={async (e) => setSt(await api().setMainSteamAccount(e.target.value))}>
        {!main && <option value="">(escolha)</option>}
        {st.accounts.map((a) => <option key={a.steamId64} value={a.steamId64}>{(a.personaName || a.accountName) + ' (' + a.accountName + ')'}</option>)}
      </select>
    </section>
  );
}
