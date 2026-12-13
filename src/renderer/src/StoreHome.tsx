// Vitrine da loja (recomendados) e janela de opções de download de um jogo.
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Cloud, Download, X } from 'lucide-react';
import type { DebridInfo, StoreHomeItem, StoreHomeSection, StoreOption } from '@shared/types';
import { api } from './format';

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
  useEffect(() => { void api().storeHome().then(setSections); }, []);
  if (!sections) return <div className="muted pad">Carregando recomendados…</div>;
  if (!sections.length) return <div className="muted pad">Não consegui carregar os recomendados (sem internet?). Use a busca acima.</div>;
  const featured = sections.find((s) => s.id === 'destaque')?.items[0];
  return (
    <div className="store-home">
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
