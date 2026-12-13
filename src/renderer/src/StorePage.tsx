import { useCallback, useEffect, useRef, useState } from 'react';
import type { DebridInfo, DownloadItem, StoreGroup, StoreHomeItem, StoreOption, StoreSource } from '@shared/types';
import { GameOptionsModal, OptionRow, StoreHome } from './StoreHome';
import { api } from './format';

type Tab = 'buscar' | 'downloads' | 'fontes';

function bytes(n: number | null | undefined) {
  if (!n) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i >= 3 ? 2 : 0).replace('.', ',')} ${u[i]}`;
}

function eta(d: DownloadItem) {
  if (!d.total || !d.speed) return '';
  const s = (d.total - d.done) / d.speed;
  if (s < 60) return `${Math.ceil(s)} s`;
  if (s < 3600) return `${Math.ceil(s / 60)} min`;
  return `${(s / 3600).toFixed(1).replace('.', ',')} h`;
}

const covers = new Map<string, string | null>();

function Cover({ name }: { name: string }) {
  const [src, setSrc] = useState<string | null | undefined>(covers.get(name));
  useEffect(() => {
    if (covers.has(name)) return;
    let alive = true;
    void api().searchMetadata(name).then((r) => {
      const norm = (x: string) => x.toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '');
      // prefere o resultado com o nome exato ("Hades" não pode pegar a capa do "Hades II")
      const img = (r.find((x) => norm(x.name) === norm(name)) ?? r[0])?.image ?? null;
      covers.set(name, img);
      if (alive) setSrc(img);
    }).catch(() => covers.set(name, null));
    return () => { alive = false; };
  }, [name]);
  return src ? <img className="store-cover" src={src} alt="" /> : <div className="store-cover empty-cover">{name.slice(0, 2).toUpperCase()}</div>;
}

export function StorePage({ onToast }: { onToast: (t: string) => void }) {
  const [tab, setTab] = useState<Tab>('buscar');
  const [query, setQuery] = useState('');
  const [groups, setGroups] = useState<StoreGroup[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  // opções das fontes do Hydra carregadas por appid (undefined = ainda não pediu)
  const [hydra, setHydra] = useState<Record<number, { loading: boolean; options: StoreOption[]; error?: string }>>({});
  const [sources, setSources] = useState<StoreSource[]>([]);
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [newUrl, setNewUrl] = useState('');
  const [dlDir, setDlDir] = useState('');
  const [dirChoices, setDirChoices] = useState<string[]>([]);
  const [picked, setPicked] = useState<StoreHomeItem | null>(null);
  const [debrid, setDebrid] = useState<{ realdebrid: DebridInfo; torbox: DebridInfo } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const loadDownloads = useCallback(async () => setDownloads(await api().downloads()), []);
  const loadSources = useCallback(async () => setSources(await api().storeSources()), []);

  useEffect(() => {
    void loadSources(); void loadDownloads();
    void api().downloadDirChoices().then((c) => { setDlDir(c.current); setDirChoices(c.folders); });
    void api().debridStatus().then(setDebrid);
    const off = api().onEvent((e) => {
      if (e.type === 'downloads-changed') void loadDownloads();
      if (e.type === 'store-changed') void loadSources();
    });
    const iv = window.setInterval(() => void loadDownloads(), 1500);
    return () => { off(); window.clearInterval(iv); };
  }, [loadDownloads, loadSources]);

  useEffect(() => {
    window.clearTimeout(timer.current);
    if (query.trim().length < 2) { setGroups([]); return; }
    timer.current = window.setTimeout(async () => setGroups(await api().storeSearch(query)), 450);
  }, [query]);

  const totalItems = sources.filter((s) => s.enabled).reduce((a, s) => a + s.itemCount, 0);
  const active = downloads.filter((d) => ['baixando', 'na fila', 'preparando', 'extraindo', 'verificando'].includes(d.status)).length;

  const toggle = async (g: StoreGroup) => {
    const next = open === g.key ? null : g.key;
    setOpen(next);
    if (!next || !g.appId || hydra[g.appId]) return;
    const appId = g.appId;
    setHydra((h) => ({ ...h, [appId]: { loading: true, options: [] } }));
    const r = await api().storeOptions(appId);
    setHydra((h) => ({ ...h, [appId]: { loading: false, options: r.options, error: r.error } }));
  };

  const download = async (o: StoreOption, via: 'direto' | 'realdebrid' | 'torbox' = 'direto') => {
    const r = await api().storeDownload({ title: o.title, source: o.source, uris: o.uris }, via);
    onToast(r.message ?? (r.ok ? 'Ok' : 'Falhou'));
    if (r.ok && !r.external) { setPicked(null); setTab('downloads'); }
  };

  return (
    <div className="store">
      <header className="toolbar">
        <div className="tabs">
          <button className={tab === 'buscar' ? 'on' : ''} onClick={() => setTab('buscar')}>Buscar</button>
          <button className={tab === 'downloads' ? 'on' : ''} onClick={() => setTab('downloads')}>Downloads{active ? ` (${active})` : ''}</button>
          <button className={tab === 'fontes' ? 'on' : ''} onClick={() => setTab('fontes')}>Fontes ({sources.length})</button>
        </div>
        {tab === 'buscar' && <input className="search" autoFocus placeholder={`Buscar em ${totalItems.toLocaleString('pt-BR')} itens…`} value={query} onChange={(e) => setQuery(e.target.value)} />}
      </header>

      {tab === 'buscar' && (
        <div className="store-body">
          {!sources.length && (
            <div className="empty-store">
              <p>Nenhuma fonte ainda. A loja usa fontes no formato do Hydra.</p>
              <button className="primary" disabled={!!busy} onClick={async () => {
                setBusy('hydra');
                try { const r = await api().storeImportHydra(); setSources(r.sources); onToast(`${r.imported} fontes importadas do Hydra`); } catch (e) { onToast(String(e)); } finally { setBusy(null); }
              }}>{busy === 'hydra' ? 'Importando e baixando as fontes…' : 'Importar as fontes do Hydra'}</button>
            </div>
          )}
          {sources.length > 0 && query.trim().length < 2 && <StoreHome onPick={setPicked} />}
          {groups.map((g) => {
            const h = g.appId ? hydra[g.appId] : undefined;
            const opts = [...(h?.options ?? []), ...g.options];
            return (
            <div key={g.key} className={`store-group ${open === g.key ? 'open' : ''}`}>
              <div className="store-head" onClick={() => toggle(g)}>
                {g.image ? <img className="store-cover" src={g.image} alt="" /> : <Cover name={g.name} />}
                <div className="grow">
                  <b>{g.name}</b>
                  <div className="muted small">
                    {h?.loading ? 'procurando nas fontes do Hydra…'
                      : opts.length ? `${opts.length} ${opts.length === 1 ? 'opção' : 'opções'} · ${[...new Set(opts.map((o) => o.source))].join(', ')}`
                      : g.appId && !h ? 'clique para ver as opções nas suas fontes' : 'nenhuma opção nas suas fontes'}
                  </div>
                </div>
                <span className="muted">{open === g.key ? '▴' : '▾'}</span>
              </div>
              {open === g.key && (
                <div className="store-options">
                  {h?.error && <div className="store-option warn small">{h.error}</div>}
                  {opts.map((o) => <OptionRow key={o.id} o={o} debrid={debrid} onDownload={download} />)}
                </div>
              )}
            </div>
            );
          })}
          {query.trim().length >= 2 && !groups.length && sources.length > 0 && <div className="empty">Nada encontrado.</div>}
        </div>
      )}

      {picked && <GameOptionsModal item={picked} debrid={debrid} onClose={() => setPicked(null)} onDownload={download} />}

      {tab === 'downloads' && (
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
      )}

      {tab === 'fontes' && (
        <div className="store-body">
          <p className="muted">Fontes no formato do Hydra (JSON com <code>downloads</code>). O launcher não vem com nenhuma fonte: só usa as que você adicionar.</p>
          <div className="row">
            <input className="grow" placeholder="https://…/fonte.json" value={newUrl} onChange={(e) => setNewUrl(e.target.value)} />
            <button disabled={!newUrl || !!busy} onClick={async () => {
              setBusy('add');
              try { setSources(await api().storeAddSource(newUrl)); setNewUrl(''); } catch (e) { onToast(String(e)); } finally { setBusy(null); }
            }}>Adicionar</button>
            <button disabled={!!busy} onClick={async () => {
              setBusy('hydra');
              try { const r = await api().storeImportHydra(); setSources(r.sources); onToast(`${r.imported} fontes importadas do Hydra`); } catch (e) { onToast(String(e)); } finally { setBusy(null); }
            }}>{busy === 'hydra' ? 'Importando…' : 'Importar do Hydra'}</button>
            <button disabled={!!busy} onClick={async () => { setBusy('ref'); try { setSources(await api().storeRefresh()); } finally { setBusy(null); } }}>{busy === 'ref' ? 'Atualizando…' : 'Atualizar todas'}</button>
          </div>
          {sources.map((s) => (
            <div key={s.id} className="source-row">
              <input type="checkbox" checked={s.enabled} onChange={async (e) => setSources(await api().storeToggleSource(s.id, e.target.checked))} />
              <div className="grow">
                <b>{s.name}</b> <span className="muted small">{s.viaHydra ? 'pela API do Hydra · ' : ''}{s.itemCount.toLocaleString('pt-BR')} itens{s.lastFetch ? ` · atualizada ${new Date(s.lastFetch).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</span>
                <div className="path muted">{s.url}</div>
                {s.lastError && <div className="warn small">{s.lastError}</div>}
              </div>
              <button onClick={async () => setSources(await api().storeRemoveSource(s.id))}>Remover</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
