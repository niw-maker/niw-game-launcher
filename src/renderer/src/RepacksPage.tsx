// Aba "Jogos Repacks": os instalados (tudo que não é da Steam) e a loja de repacks.
import { useState } from 'react';
import type { Game } from '@shared/types';
import { LibraryView } from './GameGrid';
import { StorePage } from './StorePage';

export function RepacksPage({ games, onOpen, onToast, onGoDownloads }: { games: Game[]; onOpen: (id: number) => void; onToast: (t: string) => void; onGoDownloads: () => void }) {
  const [sub, setSub] = useState<'instalados' | 'loja'>('instalados');
  return (
    <div className={sub === 'loja' ? '' : 'page-wide'}>
      <header className={`page-head ${sub === 'loja' ? 'pad-head' : ''}`}>
        <h1>Jogos Repacks</h1>
        <div className="tabs big">
          <button className={sub === 'instalados' ? 'on' : ''} onClick={() => setSub('instalados')}>Instalados</button>
          <button className={sub === 'loja' ? 'on' : ''} onClick={() => setSub('loja')}>Loja Repacks</button>
        </div>
      </header>
      {sub === 'instalados'
        ? <LibraryView games={games} base={(g) => g.source !== 'steam'} onOpen={onOpen} onToast={onToast} allowAdd />
        : <StorePage onToast={onToast} onGoDownloads={onGoDownloads} />}
    </div>
  );
}
