import { useEffect, useState } from 'react';
import type { DailyPlaytime, Game, MetadataCandidate, Session, SteamStatus } from '@shared/types';
import { api, formatHours, formatLastPlayed, imgUrl } from './format';
import { SavesPanel } from './SavesPanel';
import { TagEditor, useTags } from './tagsUi';
import { NiwInputJogo, OverlayJogo } from './NiwInputUi';
import { DesinstalarModal } from './DesinstalarModal';
import { SaveAviso } from './SaveAviso';
import { TempoZerarPainel } from './TempoZerarPainel';
import { abrirJogo, useAbrindo } from './abrindo';

interface Props {
  game: Game;
  onBack: () => void;
  onChanged: () => void;
  onToast: (t: string) => void;
}

export function GameDetail({ game, onBack, onChanged, onToast }: Props) {
  const [daily, setDaily] = useState<DailyPlaytime[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [editing, setEditing] = useState(false);
  const [metaOpen, setMetaOpen] = useState(false);
  const [steam, setSteam] = useState<SteamStatus | null>(null);
  const [desinstalando, setDesinstalando] = useState(false);

  useEffect(() => {
    if (game.source !== 'steam') return;
    void api().steamStatus().then(setSteam);
    return api().onEvent((e) => { if (e.type === 'steam-changed') void api().steamStatus().then(setSteam); });
  }, [game.source]);

  const accId = game.steamAccount ?? game.steamOwner;
  const acc = steam?.accounts.find((a) => a.steamId64 === accId);
  const extraAccount = !!acc && !acc.isMainAccount;
  const abrindo = useAbrindo().has(game.id) && !game.running;
  const launch = (online = false) => void abrirJogo(game, onToast, { online });

  useEffect(() => {
    void api().daily(game.id, 30).then(setDaily);
    void api().sessions(game.id).then(setSessions);
  }, [game.id, game.playtimeSeconds, game.running]);

  const update = async (patch: Partial<Game>) => { await api().updateGame(game.id, patch); onChanged(); };
  const max = Math.max(1, ...daily.map((d) => d.seconds));

  return (
    <div className="detail">
      <div className="hero" style={game.hero ? { backgroundImage: `url("${imgUrl(game.hero)}")` } : undefined}>
        <div className="hero-fade" />
        <button className="back" onClick={onBack}>← Biblioteca</button>
        <div className="hero-content">
          {game.cover && <img className="hero-cover" src={imgUrl(game.cover)!} alt="" />}
          <div>
            <h1>{game.name}</h1>
            <div className="meta-line">
              {[game.developer, game.releaseDate, game.genres].filter(Boolean).join(' · ')}
            </div>
          </div>
        </div>
      </div>

      <div className="action-bar">
        {game.missing && game.source === 'steam' && game.steamAppId
          ? <button className="play" onClick={async () => { await api().steamInstall(game.steamAppId!); onToast('Pedido enviado à Steam. Quando terminar, o jogo aparece como instalado.'); }}>⤓ Instalar pela Steam</button>
          : <button className="play" disabled={game.running || abrindo} onClick={() => launch(false)}>{game.running ? '● Jogando' : abrindo ? '⏳ Abrindo…' : extraAccount && acc?.inOwnSteam ? '▶ Jogar (offline)' : '▶ Jogar'}</button>}
        {extraAccount && acc?.inOwnSteam && !game.running && <button title="Abre a Steam online nesta conta, por exemplo para renovar o Denuvo" onClick={() => launch(true)}>Abrir online</button>}
        <div className="stat"><span>Tempo de jogo</span><b>{formatHours(game.playtimeSeconds)}</b></div>
        <div className="stat"><span>Últimas 2 semanas</span><b>{formatHours(game.recentSeconds)}</b></div>
        <div className="stat"><span>Última vez</span><b>{formatLastPlayed(game.lastPlayed)}</b></div>
        <div className="grow" />
        <button className={`toggle ${game.favorite ? 'on fav' : ''}`} onClick={() => update({ favorite: !game.favorite })}>★ {game.favorite ? 'Favorito' : 'Favoritar'}</button>
        <button className={`toggle ${game.completed ? 'on done' : ''}`} onClick={() => update({ completed: !game.completed })}>✔ {game.completed ? 'Zerado' : 'Marcar zerado'}</button>
      </div>

      <SaveAviso game={game} onToast={onToast} />

      <div className="detail-body">
        <div className="col-main">
          {game.description && <p className="desc">{game.description}</p>}
          <h3>Últimos 30 dias</h3>
          <div className="chart">
            {daily.map((d) => (
              <div key={d.day} className="bar-wrap" title={`${d.day.split('-').reverse().join('/')}: ${formatHours(d.seconds)}`}>
                <div className="bar" style={{ height: `${(d.seconds / max) * 100}%` }} />
              </div>
            ))}
          </div>
          <h3>Saves</h3>
          <SavesPanel game={game} onToast={onToast} />
          <h3>Sessões</h3>
          <div className="sessions">
            {sessions.slice(0, 15).map((s) => (
              <div key={s.id} className="session">
                <span>{new Date(s.start).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span>
                <span>{formatHours((s.end - s.start) / 1000)}</span>
                <span className="muted">{s.source === 'launcher' ? 'pelo launcher' : 'aberto por fora'}</span>
              </div>
            ))}
            {!sessions.length && <div className="muted">Nenhuma sessão registrada ainda. As horas contam mesmo se o jogo for aberto pela Steam ou por atalho.</div>}
          </div>
        </div>

        <div className="col-side">
          <TempoZerarPainel game={game} />
          <h3>Tags</h3>
          <GameTags game={game} onChanged={onChanged} />
          <h3>Controle</h3>
          <NiwInputJogo game={game} onToast={onToast} />
          <h3>Overlay</h3>
          <OverlayJogo game={game} onToast={onToast} />
          <h3>Informações</h3>
          <dl>
            <dt>Origem</dt><dd>{{ steam: 'Steam', pasta: 'Pasta vigiada', manual: 'Adicionado à mão', playnite: 'Importado do Playnite' }[game.source]}</dd>
            {game.source === 'steam' && steam && (
              <>
                <dt>Conta Steam</dt>
                <dd>
                  <select value={accId ?? ''} onChange={async (e) => { await api().setGameAccount(game.id, e.target.value || null); onChanged(); }}>
                    {!accId && <option value="">(desconhecida)</option>}
                    {steam.accounts.map((a) => <option key={a.steamId64} value={a.steamId64}>{(a.personaName || a.accountName) + (a.isMainAccount ? ' (principal)' : a.inOwnSteam ? '' : ' (falta adicionar)')}</option>)}
                    {accId && !acc && <option value={accId}>{accId}</option>}
                  </select>
                  {extraAccount && !acc?.inOwnSteam && <div className="warn small">Conta ainda não está na Steam do launcher.</div>}
                </dd>
              </>
            )}
            {game.exePath && <><dt>Executável</dt><dd className="path">{game.exePath}</dd></>}
            {game.installDir && <><dt>Pasta</dt><dd className="path">{game.installDir}</dd></>}
            {game.completedAt && <><dt>Zerado em</dt><dd>{new Date(game.completedAt).toLocaleDateString('pt-BR')}</dd></>}
            {game.missing && <><dt>Situação</dt><dd className="warn">Não encontrado no disco</dd></>}
          </dl>
          <div className="side-actions">
            <button onClick={() => api().openFolder(game.id)}>Abrir pasta</button>
            <button onClick={() => setEditing((v) => !v)}>Editar</button>
            <button onClick={() => setMetaOpen(true)}>Corrigir capa e dados</button>
            <button onClick={() => update({ hidden: !game.hidden })}>{game.hidden ? 'Mostrar' : 'Ocultar'}</button>
            <button onClick={() => update({ trackPlaytime: !game.trackPlaytime })}>{game.trackPlaytime ? 'Não contar horas' : 'Contar horas'}</button>
            {(!game.missing || game.source === 'steam') && <button className="danger" onClick={() => setDesinstalando(true)}>Desinstalar…</button>}
            {game.missing && game.source !== 'steam' && <button title="A pasta do jogo já foi apagada: procura configurações, entradas em Programas instalados e atalhos que ficaram para trás (saves nunca são apagados)" onClick={() => setDesinstalando(true)}>Limpar restos…</button>}
            <button className="danger" onClick={async () => { await api().removeGame(game.id); onBack(); onChanged(); }}>Remover da biblioteca</button>
          </div>
          {editing && <EditForm game={game} onSave={async (p) => { await update(p); setEditing(false); }} />}
        </div>
      </div>

      {desinstalando && <DesinstalarModal game={game} onToast={onToast} onClose={() => setDesinstalando(false)}
        onDone={(saiu) => { setDesinstalando(false); onChanged(); if (saiu) onBack(); }} />}
      {metaOpen && <MetadataDialog game={game} onClose={() => setMetaOpen(false)} onApplied={() => { setMetaOpen(false); onChanged(); }} />}
    </div>
  );
}

function EditForm({ game, onSave }: { game: Game; onSave: (p: Partial<Game>) => void }) {
  const [name, setName] = useState(game.name);
  const [exe, setExe] = useState(game.exePath ?? '');
  const [args, setArgs] = useState(game.args ?? '');
  const [hours, setHours] = useState(game.playtimeManual != null ? String(+(game.playtimeManual / 3600).toFixed(1)).replace('.', ',') : '');
  return (
    <div className="edit-form">
      <label>Nome<input value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label>Executável
        <div className="row">
          <input value={exe} onChange={(e) => setExe(e.target.value)} />
          <button onClick={async () => { const p = await api().pickExe(); if (p) setExe(p); }}>…</button>
        </div>
      </label>
      <label>Argumentos<input value={args} onChange={(e) => setArgs(e.target.value)} /></label>
      <label>Horas de antes do launcher (vazio = usar as importadas: {formatHours(game.playtimeManual != null ? 0 : game.importedSeconds)})
        <input value={hours} placeholder="ex.: 20" onChange={(e) => setHours(e.target.value)} />
      </label>
      <button className="primary" onClick={() => {
        const h = parseFloat(hours.replace(',', '.'));
        onSave({ name, exePath: exe || null, args: args || null, playtimeManual: hours.trim() === '' || isNaN(h) ? null : Math.round(h * 3600) });
      }}>Salvar</button>
    </div>
  );
}

function MetadataDialog({ game, onClose, onApplied }: { game: Game; onClose: () => void; onApplied: () => void }) {
  const [term, setTerm] = useState(game.name);
  const [results, setResults] = useState<MetadataCandidate[]>([]);
  const [busy, setBusy] = useState(false);
  const search = async () => { setBusy(true); try { setResults(await api().searchMetadata(term)); } finally { setBusy(false); } };
  useEffect(() => { void search(); }, []);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2>Corrigir capa e dados</h2>
        <div className="row">
          <input value={term} onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} autoFocus />
          <button onClick={search}>Buscar</button>
        </div>
        <div className="meta-results">
          {busy && <div className="muted">Buscando…</div>}
          {results.map((r) => (
            <button key={`${r.fonte ?? 'steam'}-${r.appId}`} className="meta-item" onClick={async () => { setBusy(true); await api().applyMetadata(game.id, r.appId, r.fonte); onApplied(); }}>
              {r.image && <img src={r.image} alt="" />}
              <span className="meta-texto"><span>{r.name}{r.ano ? ` (${r.ano})` : ''}</span>
                <span className="muted small">{r.fonte === 'igdb' ? `IGDB${r.plataformas ? ` · ${r.plataformas}` : ''}` : 'Steam'}</span></span>
            </button>
          ))}
          {!busy && !results.length && <div className="muted">Nada encontrado na Steam nem na IGDB.</div>}
        </div>
      </div>
    </div>
  );
}

function GameTags({ game, onChanged }: { game: Game; onChanged: () => void }) {
  const { tags, reload } = useTags();
  return <TagEditor itemKey={`game:${game.id}`} current={game.tags} tags={tags} onChanged={() => { void reload(); onChanged(); }} compact />;
}
