// Aba "Instalados": todos os jogos instalados (Steam e repacks), com o destaque "Hora de jogar".
import { Play, Zap } from 'lucide-react';
import type { Game } from '@shared/types';
import { api, formatHours, formatLastPlayed, imgUrl } from './format';
import { LibraryView } from './GameGrid';
import { abrirJogo, useAbrindo } from './abrindo';

export function InstalledPage({ games, onOpen, onToast }: { games: Game[]; onOpen: (id: number) => void; onToast: (t: string) => void }) {
  const recent = games.filter((g) => g.lastPlayed && !g.missing && !g.hidden && g.trackPlaytime)
    .sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
  const top = recent[0];
  const abrindo = useAbrindo();
  const launch = (g: Game) => void abrirJogo(g, onToast);
  const installedCount = games.filter((g) => !g.missing && !g.hidden).length;
  const hours = Math.round(games.reduce((a, g) => a + g.playtimeSeconds, 0) / 3600);

  const header = (
    <>
      {top && (
        <section className="gametime" style={top.hero ? { backgroundImage: `url("${imgUrl(top.hero)}")` } : undefined}>
          <div className="gametime-fade" />
          <div className="gametime-text">
            <span className="kicker"><Zap size={14} /> Hora de jogar</span>
            <h1>{top.name}</h1>
            <p>{top.running ? 'Rodando agora' : `${formatHours(top.playtimeSeconds)} jogadas · última vez ${formatLastPlayed(top.lastPlayed).toLowerCase()}`}</p>
            <div className="row">
              <button className="cta" onClick={() => launch(top)} disabled={top.running || abrindo.has(top.id)}><Play size={18} fill="currentColor" /> {top.running ? 'Jogando' : abrindo.has(top.id) ? 'Abrindo…' : 'Continuar'}</button>
              <button className="ghost-btn" onClick={() => onOpen(top.id)}>Detalhes</button>
            </div>
          </div>
          <div className="gametime-stats">
            <div><b>{installedCount}</b><span>instalados</span></div>
            <div><b>{hours.toLocaleString('pt-BR')}</b><span>horas jogadas</span></div>
          </div>
        </section>
      )}
      {recent.length > 1 && (
        <section className="continue">
          <h2>Continue de onde parou</h2>
          <div className="continue-row">
            {recent.slice(1, 5).map((g) => (
              <div key={g.id} className="continue-card" style={g.hero ? { backgroundImage: `url("${imgUrl(g.hero)}")` } : undefined} onClick={() => onOpen(g.id)}>
                <div className="continue-fade" />
                <div className="continue-info">
                  <b>{g.name}</b>
                  <span>{formatHours(g.playtimeSeconds)} · {formatLastPlayed(g.lastPlayed)}</span>
                </div>
                <button className="round-play" title="Jogar" onClick={(e) => { e.stopPropagation(); void launch(g); }}><Play size={18} fill="currentColor" /></button>
              </div>
            ))}
          </div>
        </section>
      )}
      <h2 className="section-title">Todos os instalados</h2>
    </>
  );

  return (
    <div className="page-wide">
      <LibraryView games={games} base={() => true} onOpen={onOpen} onToast={onToast} header={header} allowAdd />
    </div>
  );
}
