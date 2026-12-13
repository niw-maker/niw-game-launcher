// Vitrine da loja (recomendados) e janela de opções de download de um jogo.
import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronLeft, ChevronRight, Cloud, Download, Star, X } from 'lucide-react';
import type { DebridInfo, StoreHomeItem, StoreHomeSection, StoreOption } from '@shared/types';
import { api } from './format';
import { itemTags, matches, TagEditor, TagFilterBar, useTags, type TagFilter } from './tagsUi';

export function OptionRow({ o, debrid, onDownload }: {
  o: StoreOption;
  debrid: { realdebrid: DebridInfo; torbox: DebridInfo } | null;
  onDownload: (o: StoreOption, via: 'direto' | 'realdebrid' | 'torbox') => void;
}) {
  return (
    <div className="store-option">
      <div className="grow">
        <div className="opt-title">{o.title}</div>
        <div className="muted small">
          {o.password ? `senha: ${o.password} · ` : ''}{o.source} · {o.fileSize ?? 'tamanho ?'} · {o.uploadDate ? new Date(o.uploadDate).toLocaleDateString('pt-BR') : 'data ?'}
          {' · '}{o.uris.some((u) => u.startsWith('magnet:')) ? 'torrent' : `${o.uris.length} ${o.uris.length === 1 ? 'link' : 'links'}`}
        </div>
      </div>
      <div className="opt-actions">
        <button className="primary" onClick={() => onDownload(o, 'direto')}><Download size={15} /> Baixar</button>
        {debrid?.realdebrid.configured && <button title="Baixar pelo Real-Debrid" onClick={() => onDownload(o, 'realdebrid')}><Cloud size={15} /> Real-Debrid</button>}
        {debrid?.torbox.configured && <button title="Baixar pelo TorBox" onClick={() => onDownload(o, 'torbox')}><Cloud size={15} /> TorBox</button>}
      </div>
    </div>
  );
}

function Row({ section, onPick }: { section: StoreHomeSection; onPick: (i: StoreHomeItem) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const scroll = (dir: number) => ref.current?.scrollBy({ left: dir * ref.current.clientWidth * 0.85, behavior: 'smooth' });
  return (
    <section className="shelf">
      <div className="shelf-head">
        <h2>{section.title}</h2>
        <div className="shelf-nav">
          <button className="icon-btn" onClick={() => scroll(-1)}><ChevronLeft size={18} /></button>
          <button className="icon-btn" onClick={() => scroll(1)}><ChevronRight size={18} /></button>
        </div>
      </div>
      <div className="shelf-row" ref={ref}>
        {section.items.map((it) => (
          <button key={it.appId} className="shelf-card" onClick={() => onPick(it)} title={it.name}>
            {it.cover
              ? <img src={it.cover} alt="" loading="lazy" onError={(e) => { if (it.header && e.currentTarget.src !== it.header) { e.currentTarget.src = it.header; e.currentTarget.classList.add('wide'); } }} />
              : <img className="wide" src={it.header ?? ''} alt="" loading="lazy" />}
            <span className="shelf-name">{it.name}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

export function StoreHome({ onPick }: { onPick: (i: StoreHomeItem) => void }) {
  const [sections, setSections] = useState<StoreHomeSection[] | null>(null);
  const { tags, marks } = useTags();
  const [filters, setFilters] = useState<TagFilter[]>([]);
  const [names, setNames] = useState<Record<number, string>>({});
  useEffect(() => { void api().storeHome().then(setSections); }, []);
  useEffect(() => { void api().tagsAppNames().then(setNames); }, [marks]);
  // "Minha lista": jogos da loja que você marcou (favorito, zerado ou suas tags)
  const mine = Object.keys(marks).filter((k) => k.startsWith('app:')).map((k) => Number(k.slice(4)))
    .filter((appId) => names[appId] && matches({ appId, installed: true }, filters, marks));
  const listView = filters.length > 0 && (
    <section className="shelf">
      <div className="shelf-head"><h2>Minha lista ({mine.length})</h2></div>
      <div className="mylist">
        {mine.map((appId) => (
          <button key={appId} className="shelf-card" onClick={() => onPick({ appId, name: names[appId], cover: `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/library_600x900_2x.jpg`, header: `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/header.jpg`, hero: null, description: null, genres: [] })}>
            <img src={`https://cdn.akamai.steamstatic.com/steam/apps/${appId}/library_600x900_2x.jpg`} alt="" loading="lazy" onError={(e) => { e.currentTarget.src = `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/header.jpg`; }} />
            <span className="shelf-name">{names[appId]}</span>
          </button>
        ))}
        {!mine.length && <div className="muted">Nenhum jogo da loja com essas marcações. Marque jogos pela janela de cada um (estrela, zerado ou tags).</div>}
      </div>
    </section>
  );
  const bar = <TagFilterBar tags={tags} value={filters} onChange={setFilters} hide={['nao-instalado', 'nao-zerado']} />;
  if (filters.length) return <div className="store-home">{bar}{listView}</div>;
  if (!sections) return <div className="store-home">{bar}<div className="muted pad">Carregando recomendados…</div></div>;
  if (!sections.length) return <div className="store-home">{bar}<div className="muted pad">Não consegui carregar os recomendados (sem internet?). Use a busca acima.</div></div>;
  const featured = sections.find((s) => s.id === 'destaque')?.items[0];
  return (
    <div className="store-home">
      {bar}
      {featured && (
        <button className="feature" style={{ backgroundImage: featured.hero ? `url("${featured.hero}")` : undefined }} onClick={() => onPick(featured)}>
          <div className="feature-fade" />
          <div className="feature-text">
            <span className="pill">Destaque</span>
            <h1>{featured.name}</h1>
            {featured.description && <p>{featured.description}</p>}
          </div>
        </button>
      )}
      {sections.filter((s) => s.id !== 'destaque').map((s) => <Row key={s.id} section={s} onPick={onPick} />)}
    </div>
  );
}

/** Janela com as opções de download de um jogo da Steam (fontes do Hydra). */
export function GameOptionsModal({ item, debrid, onClose, onDownload }: {
  item: { appId: number; name: string; hero?: string | null; header?: string | null; description?: string | null };
  debrid: { realdebrid: DebridInfo; torbox: DebridInfo } | null;
  onClose: () => void;
  onDownload: (o: StoreOption, via: 'direto' | 'realdebrid' | 'torbox') => void;
}) {
  const [opts, setOpts] = useState<StoreOption[] | null>(null);
  const [error, setError] = useState<string | undefined>();
  const { tags, marks, reload } = useTags();
  const ids = itemTags({ appId: item.appId, installed: true }, marks);
  const flag = async (f: 'favorite' | 'completed') => { await api().setAppFlag(item.appId, f, !ids.includes(f === 'favorite' ? -1 : -2), item.name); await reload(); };
  useEffect(() => {
    void api().storeOptions(item.appId).then((r) => { setOpts(r.options); setError(r.error); });
  }, [item.appId]);
  const bg = item.hero ?? `https://cdn.akamai.steamstatic.com/steam/apps/${item.appId}/library_hero.jpg`;
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal game-modal" onClick={(e) => e.stopPropagation()}>
        <div className="game-modal-hero" style={{ backgroundImage: `url("${bg}")` }}>
          <div className="feature-fade" />
          <button className="icon-btn close" onClick={onClose}><X size={18} /></button>
          <h2>{item.name}</h2>
        </div>
        <div className="game-modal-body">
          <div className="row">
            <button className={`chip ${ids.includes(-1) ? 'on' : ''}`} onClick={() => flag('favorite')}><Star size={14} fill={ids.includes(-1) ? 'currentColor' : 'none'} />Favorito</button>
            <button className={`chip ${ids.includes(-2) ? 'on' : ''}`} onClick={() => flag('completed')}><CheckCircle2 size={14} />Zerado</button>
            <TagEditor itemKey={`app:${item.appId}`} name={item.name} current={ids.filter((x) => x > 0)} tags={tags} onChanged={() => void reload()} compact />
          </div>
          {item.description && <p className="muted">{item.description}</p>}
          {!opts && <div className="muted">Procurando nas suas fontes…</div>}
          {error && <div className="warn small">{error}</div>}
          {opts && !opts.length && !error && <div className="muted">Nenhuma opção nas suas fontes para este jogo.</div>}
          {opts?.map((o) => <OptionRow key={o.id} o={o} debrid={debrid} onDownload={onDownload} />)}
        </div>
      </div>
    </div>
  );
}
