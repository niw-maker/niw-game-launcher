// Aviso grande de save na tela do jogo: save não encontrado (nada vai para a nuvem) ou save que não mudou depois de jogar.
// Repacks nem sempre salvam no caminho oficial; aqui o usuário informa a pasta ou escolhe uma das que o jogo alterou.
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, FolderOpen, Search } from 'lucide-react';
import type { Game, SaveInfo } from '@shared/types';
import { api } from './format';

export function SaveAviso({ game, onToast }: { game: Game; onToast: (t: string) => void }) {
  const [info, setInfo] = useState<SaveInfo | null>(null);
  const [procurando, setProcurando] = useState(false);
  const [procurou, setProcurou] = useState(false);
  const load = useCallback(async () => setInfo(await api().saveInfo(game.id, false)), [game.id]);
  useEffect(() => {
    void load();
    return api().onEvent((e) => { if ((e.type === 'saves-changed' && e.gameId === game.id) || e.type === 'game-stopped') void load(); });
  }, [load, game.id]);

  const a = info?.alerta;
  if (!a || game.missing) return null;
  const naoAchou = a.tipo === 'nao-encontrado';
  const jogou = game.playtimeSeconds > 0;

  return (
    <div className={`save-aviso ${naoAchou ? 'grave' : ''}`}>
      <div className="save-aviso-titulo"><AlertTriangle size={20} />
        {naoAchou ? 'Save não encontrado: o progresso deste jogo NÃO está sendo guardado (nem no PC, nem na nuvem)' : 'O save deste jogo pode não estar sendo guardado'}
      </div>
      <p>
        {naoAchou
          ? game.source === 'steam'
            ? 'O launcher não achou o save deste jogo da Steam: ele fica só na Steam (sem cópia no Drive e no servidor). Verifique qual é a pasta do save do jogo e informe aqui.'
            : 'Repacks nem sempre salvam no lugar oficial. Verifique qual é a pasta do save do jogo e informe aqui.'
          : `Você jogou ${a.minutos} min e o save que o launcher conhece não mudou. O jogo pode salvar em outro lugar: confira a pasta abaixo.`}
      </p>
      {a.sugestoes.length > 0 && (
        <div className="save-sugestoes">
          <div className="small muted">Pastas que o jogo alterou na última sessão (a de cima é a mais provável):</div>
          {a.sugestoes.map((s) => (
            <div key={s.pasta} className="save-sugestao">
              <div className="des-texto">
                <span className="path">{s.pasta}</span>
                <span className="des-caminho">{s.total} {s.total === 1 ? 'arquivo alterado' : 'arquivos alterados'}: {s.arquivos.join(', ')}{s.total > s.arquivos.length ? '…' : ''}</span>
              </div>
              <button className="primary" onClick={async () => {
                setInfo(await api().confirmarPastaSave(game.id, s.pasta));
                onToast('Pasta do save confirmada: backup feito');
              }}>Usar esta pasta</button>
            </div>
          ))}
        </div>
      )}
      {procurou && !a.sugestoes.length && (
        <p className="small">Não achei nenhuma pasta alterada na última sessão. Jogue até o jogo salvar (ou salve manualmente), feche o jogo e procure de novo.</p>
      )}
      {!jogou && !a.sugestoes.length && !procurou && (
        <p className="small muted">Dica: jogue até o jogo salvar e feche-o. O launcher olha o que o jogo alterou e sugere a pasta sozinho.</p>
      )}
      <div className="row">
        <button className={naoAchou && !a.sugestoes.length ? 'primary' : ''} onClick={async () => { const r = await api().addSavePath(game.id); if (r) { setInfo(r); onToast('Pasta do save adicionada'); } }}>
          <FolderOpen size={15} />Informar a pasta do save
        </button>
        {jogou && (
          <button disabled={procurando} onClick={async () => {
            setProcurando(true);
            try { setInfo(await api().procurarSave(game.id)); setProcurou(true); } finally { setProcurando(false); }
          }}><Search size={15} />{procurando ? 'Procurando…' : 'Procurar pelo que o jogo alterou'}</button>
        )}
        {!naoAchou && <button onClick={async () => setInfo(await api().ignorarAlertaSave(game.id))}>O save está certo assim</button>}
        {naoAchou && <button className="link" onClick={async () => {
          if (!window.confirm('Este jogo/programa realmente não tem save? O launcher deixa de avisar e nada dele vai para a nuvem.')) return;
          setInfo(await api().ignorarAlertaSave(game.id, true));
        }}>Este jogo não tem save</button>}
      </div>
    </div>
  );
}

/** ids dos jogos com aviso de save (marca nas capas). */
let cache: number[] = [];
const ouvintes = new Set<(x: number[]) => void>();
let ligado = false;
export function useAlertasSave(): Set<number> {
  const [ids, setIds] = useState(cache);
  useEffect(() => {
    ouvintes.add(setIds);
    if (!ligado) {
      ligado = true;
      const carrega = async () => { cache = await api().alertasSave(); ouvintes.forEach((f) => f(cache)); };
      void carrega();
      api().onEvent((e) => { if (e.type === 'saves-changed' || e.type === 'game-stopped' || e.type === 'library-changed') void carrega(); });
    }
    return () => { ouvintes.delete(setIds); };
  }, []);
  return new Set(ids);
}
