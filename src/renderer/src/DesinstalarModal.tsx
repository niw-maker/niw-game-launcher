// Janela "Desinstalar": procura tudo o que o jogo deixou no PC, mostra a lista com tamanhos e apaga o que estiver marcado.
import { useEffect, useMemo, useState } from 'react';
import { Lock, Trash2, X } from 'lucide-react';
import type { DesinstalarResultado, Game, RestoItem, RestoTipo } from '@shared/types';
import { api } from './format';

const GRUPOS: { tipo: RestoTipo; titulo: string }[] = [
  { tipo: 'steam', titulo: 'Jogo da Steam' },
  { tipo: 'pasta-jogo', titulo: 'Jogo' },
  { tipo: 'dados', titulo: 'Dados e configurações' },
  { tipo: 'registro', titulo: 'Registro do Windows' },
  { tipo: 'atalho', titulo: 'Atalhos' },
];

export function tamanhoTxt(b: number): string {
  if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} GB`;
  if (b >= 1024 ** 2) return `${Math.round(b / 1024 ** 2)} MB`;
  if (b > 0) return `${Math.max(1, Math.round(b / 1024))} KB`;
  return '';
}

export function DesinstalarModal({ game, onClose, onDone, onToast }: { game: Game; onClose: () => void; onDone: (saiu: boolean) => void; onToast: (t: string) => void }) {
  const [itens, setItens] = useState<RestoItem[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [marcados, setMarcados] = useState<Set<string>>(new Set());
  const [tirar, setTirar] = useState(false);
  const [apagando, setApagando] = useState(false);
  const [res, setRes] = useState<DesinstalarResultado | null>(null);

  useEffect(() => {
    void api().desinstalarProcurar(game.id).then((r) => {
      if (r.message) setErro(r.message);
      setItens(r.itens);
      setMarcados(new Set(r.itens.filter((x) => x.marcado && !x.mantido).map((x) => x.id)));
    });
  }, [game.id]);

  const escolhidos = useMemo(() => (itens ?? []).filter((x) => marcados.has(x.id) && !x.mantido), [itens, marcados]);
  const mantidos = (itens ?? []).filter((x) => x.mantido);
  const total = escolhidos.reduce((s, x) => s + x.bytes, 0);
  const precisaAdmin = escolhidos.some((x) => x.admin);
  const alterna = (id: string) => setMarcados((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <div className="modal-bg" onClick={apagando ? undefined : onClose}>
      <div className="modal desinstalar" onClick={(e) => e.stopPropagation()}>
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h2 style={{ margin: 0 }}>{game.missing && game.source !== 'steam' ? 'Restos de' : 'Desinstalar'} {game.name}</h2>
          {!apagando && <button className="icon-btn" onClick={() => { if (res) onDone(tirar); else onClose(); }}><X size={18} /></button>}
        </div>

        {res ? (
          <div className="des-resultado">
            <p><b>{res.apagados}</b> {res.apagados === 1 ? 'item apagado' : 'itens apagados'}{res.liberados > 0 && <> · <b>{tamanhoTxt(res.liberados)}</b> liberados</>}.</p>
            {res.savesGuardados && <p className="small">Os saves que estavam dentro da pasta do jogo foram copiados para:<br /><span className="des-caminho">{res.savesGuardados}</span></p>}
            {mantidos.length > 0 && <p className="muted small">Os saves fora da pasta do jogo continuam onde estavam.</p>}
            {res.message && <p className="warn small">{res.message}</p>}
            {res.falhas.length > 0 && <div className="warn small">Não consegui apagar:<ul>{res.falhas.map((f) => <li key={f}>{f}</li>)}</ul></div>}
            <div className="row" style={{ justifyContent: 'flex-end' }}><button className="primary" onClick={() => onDone(tirar)}>Fechar</button></div>
          </div>
        ) : !itens ? (
          <p className="muted">Procurando tudo o que o jogo deixou no PC…</p>
        ) : erro ? (
          <p className="warn">{erro}</p>
        ) : (
          <>
            <p className="muted small">Isto é o que o jogo deixou no PC. Desmarque o que quiser manter. É apagado de vez, sem passar pela Lixeira. <b>Saves nunca são apagados.</b></p>
            {!itens.length && <p>Não achei nada do jogo no PC.</p>}
            <div className="des-lista">
              {GRUPOS.map((g) => {
                const doGrupo = itens.filter((x) => x.tipo === g.tipo && !x.mantido);
                if (!doGrupo.length) return null;
                return (
                  <div key={g.tipo} className="des-grupo">
                    <div className="des-grupo-titulo">{g.titulo}</div>
                    {doGrupo.map((x) => (
                      <label key={x.id} className="des-item" title={x.caminho}>
                        <input type="checkbox" checked={marcados.has(x.id)} onChange={() => alterna(x.id)} />
                        <span className="des-texto"><span>{x.rotulo}{x.admin ? ' 🛡' : ''}</span><span className="des-caminho">{x.caminho}</span></span>
                        <span className="des-tam">{tamanhoTxt(x.bytes)}</span>
                      </label>
                    ))}
                  </div>
                );
              })}
            </div>
            {mantidos.length > 0 && (
              <div className="des-grupo des-mantidos">
                <div className="des-grupo-titulo">Ficam no PC (saves)</div>
                {mantidos.map((x) => (
                  <div key={x.id} className="des-item" title={x.caminho}>
                    <Lock size={14} />
                    <span className="des-texto"><span>{x.rotulo} · <span className="muted">{x.mantido}</span></span><span className="des-caminho">{x.caminho}</span></span>
                    <span className="des-tam">{tamanhoTxt(x.bytes)}</span>
                  </div>
                ))}
              </div>
            )}
            <label className="check small"><input type="checkbox" checked={tirar} onChange={(e) => setTirar(e.target.checked)} />
              Tirar também da biblioteca (senão ele fica como "não instalado", com as horas jogadas)</label>
            {precisaAdmin && <p className="muted small">🛡 = precisa de permissão de administrador: o Windows pede uma vez só.</p>}
            <div className="row" style={{ justifyContent: 'space-between', marginTop: 8 }}>
              <span className="muted small">{escolhidos.length} {escolhidos.length === 1 ? 'item' : 'itens'}{total > 0 && ` · ${tamanhoTxt(total)}`}</span>
              <div className="row">
                <button disabled={apagando} onClick={onClose}>Cancelar</button>
                <button className="danger" disabled={apagando || !escolhidos.length} onClick={async () => {
                  setApagando(true);
                  try {
                    const r = await api().desinstalar(game.id, { ids: escolhidos.map((x) => x.id), tirarDaBiblioteca: tirar });
                    setRes(r);
                    if (r.ok) onToast(`${game.name}: ${game.missing ? "restos apagados" : "desinstalado"}${r.liberados ? `: ${tamanhoTxt(r.liberados)} liberados` : ''}`);
                  } finally { setApagando(false); }
                }}><Trash2 size={15} />{apagando ? 'Apagando…' : game.missing && game.source !== 'steam' ? 'Apagar restos' : 'Desinstalar'}</button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
