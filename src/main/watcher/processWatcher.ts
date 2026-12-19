// Mantém o vigia de processos (PowerShell em segundo plano) e registra as sessões de jogo.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { Db } from '../db';
import { GameMatcher, parseProcessSnapshot, type RunningProcess } from './matcher';

/** Sessões menores que isso são descartadas (abriu e fechou na hora). */
export const MIN_SESSION_MS = 30_000;

export class PlaytimeTracker extends EventEmitter {
  private open = new Map<number, number>(); // gameId -> sessionId
  private matcher: GameMatcher | null = null;
  /** Jogos abertos pelo launcher nesta sessão (para marcar a origem). */
  readonly launchedByUs = new Set<number>();
  /** Processos de cada jogo rodando na última foto (o overlay usa para entrar em jogos abertos por fora). */
  processos = new Map<number, RunningProcess[]>();

  constructor(private db: Db, private extraRoots: () => string[]) { super(); }

  rebuildIndex() {
    const games = this.db.rawGames()
      .filter((r) => r.track_playtime)
      .map((r) => ({ id: Number(r.id), installDir: (r.install_dir as string) ?? null, exePath: (r.exe_path as string) ?? null }));
    this.matcher = new GameMatcher(games, this.extraRoots());
  }

  runningIds(): number[] { return [...this.open.keys()]; }

  /** Processa uma foto dos processos. `now` é injetável para os testes. */
  tick(processes: RunningProcess[], now = Date.now()) {
    if (!this.matcher) this.rebuildIndex();
    this.processos = this.matcher!.matchProcessos(processes);
    const running = new Set(this.processos.keys());
    for (const id of running) {
      const sid = this.open.get(id);
      if (sid === undefined) {
        const source = this.launchedByUs.has(id) ? 'launcher' : 'vigia';
        this.open.set(id, this.db.beginSession(id, now, source));
        this.emit('started', id);
      } else {
        this.db.touchSession(sid, now);
      }
    }
    for (const [id, sid] of this.open) {
      if (running.has(id)) continue;
      // a sessão termina na última vez em que o jogo foi visto (já gravada no tick anterior)
      this.db.dropShortSession(sid, MIN_SESSION_MS);
      this.open.delete(id);
      this.launchedByUs.delete(id);
      this.emit('stopped', id);
    }
  }

  /** Fecha tudo (launcher saindo). */
  closeAll(now = Date.now()) {
    for (const [id, sid] of this.open) this.db.touchSession(sid, now);
    this.open.clear();
  }
}

export class ProcessWatcher {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private stopped = false;

  constructor(private scriptPath: string, private onSnapshot: (p: RunningProcess[]) => void, private intervalSec = 5) {}

  start() {
    this.stopped = false;
    this.child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptPath, '-Intervalo', String(this.intervalSec)], { windowsHide: true });
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let idx: number;
      while ((idx = this.buffer.indexOf('@@FIM')) >= 0) {
        const block = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 5);
        if (block) {
          try { this.onSnapshot(parseProcessSnapshot(block)); } catch (e) { console.error('[vigia]', e); }
        }
      }
    });
    this.child.on('exit', () => {
      this.child = null;
      // se o PowerShell morrer, volta sozinho
      if (!this.stopped) setTimeout(() => this.start(), 5000);
    });
  }

  stop() {
    this.stopped = true;
    this.child?.kill();
    this.child = null;
  }
}
