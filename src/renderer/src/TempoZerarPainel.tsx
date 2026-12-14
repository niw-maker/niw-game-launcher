// Painel "Tempo para zerar" (IGDB) na tela do jogo, com o tempo jogado comparado e o atalho para o HowLongToBeat.
import { useEffect, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { Game, TempoZerar } from '@shared/types';
import { api } from './format';

const horas = (s: number | null) => (s == null ? '—' : s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : `${(s / 3600).toLocaleString('pt-BR', { maximumFractionDigits: s < 36000 ? 1 : 0 })} h`);

export function TempoZerarPainel({ game }: { game: Game }) {
  const [r, setR] = useState<{ disponivel: boolean; dados: TempoZerar | null; erro?: string } | null>(null);
  useEffect(() => { setR(null); void api().tempoParaZerar(game.id).then(setR); }, [game.id]);
  if (!r || !r.disponivel) return null;
  const d = r.dados;
  const tem = !!d && (d.correndo || d.normal || d.completo);
  const hltb = () => void api().abrirLink(`https://howlongtobeat.com/?q=${encodeURIComponent(game.name)}`);
  // referência da barra: o tempo "normal" (ou o que existir)
  const ref = d?.normal ?? d?.correndo ?? d?.completo ?? null;
  const pct = ref ? Math.min(100, (game.playtimeSeconds / ref) * 100) : 0;

  return (
    <>
      <h3>Tempo para zerar</h3>
      <div className="ttb">
        {tem ? (
          <>
            <div className="ttb-grade">
              <div><span>Corrido</span><b>{horas(d!.correndo)}</b></div>
              <div className="destaque"><span>Normal</span><b>{horas(d!.normal)}</b></div>
              <div><span>100%</span><b>{horas(d!.completo)}</b></div>
            </div>
            {ref && game.playtimeSeconds > 0 && (
              <>
                <div className="bar-track"><div className={`bar-fill ${pct >= 100 ? 'ok' : ''}`} style={{ width: `${Math.max(2, pct)}%` }} /></div>
                <div className="small">{pct >= 100 ? `Você já passou do tempo normal (${horas(game.playtimeSeconds)} jogadas)` : `Você jogou ${horas(game.playtimeSeconds)} · ${Math.floor(pct)}% do tempo normal`}</div>
              </>
            )}
            <div className="muted small">
              IGDB · {d!.jogadores} {d!.jogadores === 1 ? 'jogador informou' : 'jogadores informaram'}
              {d!.jogadores < 5 && ' (poucos dados: pode estar impreciso)'}
            </div>
          </>
        ) : (
          <div className="muted small">{r.erro ? `Não consegui consultar agora (${r.erro}).` : 'Sem tempo informado na IGDB para este jogo.'}</div>
        )}
        <button className="link" onClick={hltb}><ExternalLink size={13} /> Ver no HowLongToBeat</button>
      </div>
    </>
  );
}
