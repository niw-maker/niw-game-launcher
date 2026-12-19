import { useCallback, useEffect, useRef, useState } from 'react';
import type { DebridInfo, DownloadItem, StoreGroup, StoreHomeItem, StoreOption, StoreSource } from '@shared/types';
import { GameOptionsModal, OptionRow, StoreHome } from './StoreHome';
import { api } from './format';

type Tab = 'buscar' | 'fontes';

export function bytes(n: number | null | undefined) {
  if (!n) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i >= 3 ? 2 : 0).replace('.', ',')} ${u[i]}`;
}

export function eta(d: DownloadItem) {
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

export function StorePage({ onToast, onGoDownloads }: { onToast: (t: string) => void; onGoDownloads?: () => void }) {
  const [tab, setTab] = useState<Tab>('buscar');
  const [query, setQuery] = useState('');
  const [groups, setGroups] = useState<StoreGroup[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  // opções das fontes do Hydra carregadas por appid (undefined = ainda não pediu)
  const [hydra, setHydra] = useState<Record<number, { loading: boolean; options: StoreOption[]; error?: string }>>({});
  const [sources, setSources] = useState<StoreSource[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [newUrl, setNewUrl] = useState('');
  const [picked, setPicked] = useState<StoreHomeItem | null>(null);
  const [debrid, setDebrid] = useState<{ realdebrid: DebridInfo; torbox: DebridInfo } | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const loadSources = useCallback(async () => setSources(await api().storeSources()), []);

  useEffect(() => {
    void loadSources();
    void api().debridStatus().then(setDebrid);
    const off = api().onEvent((e) => {
      if (e.type === 'store-changed') void loadSources();
    });
    return off;
  }, [loadSources]);

  useEffect(() => {
    window.clearTimeout(timer.current);
    if (query.trim().length < 2) { setGroups([]); return; }
    timer.current = window.setTimeout(async () => setGroups(await api().storeSearch(query)), 450);
  }, [query]);

  const totalItems = sources.filter((s) => s.enabled).reduce((a, s) => a + s.itemCount, 0);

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
    const r = await api().storeDownload({ title: o.title, source: o.source, uris: o.uris, sizeBytes: o.sizeBytes }, via);
    onToast(r.message ?? (r.ok ? 'Ok' : 'Falhou'));
    if (r.ok && !r.external) { setPicked(null); onGoDownloads?.(); }
  };

  return (
    <div className="store">
      <header className="toolbar">
        <div className="tabs">
          <button className={tab === 'buscar' ? 'on' : ''} onClick={() => setTab('buscar')}>Buscar</button>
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
                try { const r = await api().storeImportHydra(); setSources(r.sources); onToast(r.message ?? `${r.imported} fontes importadas do Hydra`); } catch (e) { onToast(String(e)); } finally { setBusy(null); }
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
              try { const r = await api().storeImportHydra(); setSources(r.sources); onToast(r.message ?? `${r.imported} fontes importadas do Hydra`); } catch (e) { onToast(String(e)); } finally { setBusy(null); }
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
