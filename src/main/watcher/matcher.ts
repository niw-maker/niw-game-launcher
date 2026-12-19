// Descobre quais jogos da biblioteca estão rodando a partir da lista de processos.
import { basename, parse } from 'node:path';

export interface RunningProcess {
  pid: number;
  name: string;
  path: string;
}

export interface WatchedGame {
  id: number;
  installDir: string | null;
  exePath: string | null;
}

interface IndexEntry {
  id: number;
  dir: string | null; // minúsculo, terminado em "\"
  exe: string | null; // nome do exe sem .exe, minúsculo
}

/** Pastas largas demais para identificar um jogo (raiz do disco, steamapps\common, pastas vigiadas). */
export function isTooBroad(dir: string, extraRoots: string[] = []): boolean {
  const d = normDir(dir);
  const { root } = parse(d);
  if (d === normDir(root)) return true;
  if (/\\steamapps\\(common\\)?$/.test(d)) return true;
  if (/^[a-z]:\\(program files( \(x86\))?|arquivos de programas|windows|users\\[^\\]+)\\$/.test(d)) return true;
  if (/^[a-z]:\\users\\[^\\]+\\(documents|desktop|downloads|appdata(\\[^\\]+)?)\\$/.test(d)) return true;
  return extraRoots.some((r) => normDir(r) === d);
}

export function normDir(dir: string): string {
  let d = dir.replace(/\//g, '\\').toLowerCase();
  if (!d.endsWith('\\')) d += '\\';
  return d;
}

export class GameMatcher {
  private entries: IndexEntry[] = [];
  private byExe = new Map<string, number[]>();

  constructor(games: WatchedGame[], extraRoots: string[] = []) {
    for (const g of games) {
      const dir = g.installDir && !isTooBroad(g.installDir, extraRoots) ? normDir(g.installDir) : null;
      const exe = g.exePath && /\.exe$/i.test(g.exePath) ? basename(g.exePath).replace(/\.exe$/i, '').toLowerCase() : null;
      if (!dir && !exe) continue;
      this.entries.push({ id: g.id, dir, exe });
      if (exe) this.byExe.set(exe, [...(this.byExe.get(exe) ?? []), g.id]);
    }
    // pastas mais específicas primeiro (jogo dentro de pasta de outro jogo)
    this.entries.sort((a, b) => (b.dir?.length ?? 0) - (a.dir?.length ?? 0));
  }

  /** Retorna os ids dos jogos rodando. */
  match(processes: RunningProcess[]): Set<number> { return new Set(this.matchProcessos(processes).keys()); }

  /** Processos de cada jogo rodando. */
  matchProcessos(processes: RunningProcess[]): Map<number, RunningProcess[]> {
    const running = new Map<number, RunningProcess[]>();
    const add = (id: number, p: RunningProcess) => running.set(id, [...(running.get(id) ?? []), p]);
    for (const p of processes) {
      if (p.path) {
        const lp = p.path.toLowerCase();
        const hit = this.entries.find((e) => e.dir && lp.startsWith(e.dir));
        if (hit) { add(hit.id, p); continue; }
      }
      // sem caminho (processo elevado) ou fora da pasta: compara o nome do exe,
      // mas só quando o nome identifica um único jogo
      if (!p.path) {
        const ids = this.byExe.get(p.name.toLowerCase());
        if (ids && ids.length === 1) add(ids[0], p);
      }
    }
    return running;
  }
}

export function parseProcessSnapshot(line: string): RunningProcess[] {
  const out: RunningProcess[] = [];
  for (const item of line.split('\t')) {
    const [pid, name, ...rest] = item.split('|');
    if (!pid || !name) continue;
    out.push({ pid: Number(pid), name, path: rest.join('|').trim() });
  }
  return out;
}
