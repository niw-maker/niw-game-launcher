// Overlay em jogos que o launcher não abriu (abertos pela Steam, por atalho, pelo Hydra…): quando o vigia de
// processos vê um jogo da biblioteca rodando, o launcher põe a DLL do Niw Input no processo dele, como o
// RivaTuner faz, e liga só o contador de FPS (o controle fica com quem abriu o jogo).
// Por segurança fica de fora: jogo com anti-cheat na pasta, jogo da Steam com VAC (DLL de fora pode dar
// banimento) e jogo com o overlay "desligado" (ou o Niw Input "desligado", no modo padrão).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Db, GameRow } from '../db';
import type { RunningProcess } from '../watcher/matcher';
import { temAntiCheat, type NiwInput } from './niwInput';
import { readPe } from './pe';

/** Processos que não desenham o jogo (ajudantes, relatórios de erro, launchers, anti-cheat). */
export function ehAjudante(exe: string): boolean {
  return /crash|report|unins|setup|redist|vcredist|dxsetup|launcher|helper|easyanticheat|battleye|beservice|cefprocess|webhelper|update|ffmpeg/i.test(basename(exe));
}

export type Vac = (appId: number) => Promise<boolean | null>;

/** A Steam diz se o jogo usa VAC (categoria 8 da loja). null = não deu para saber. */
export async function vacPelaLoja(appId: number): Promise<boolean | null> {
  try {
    const r = await fetch(`https://store.steampowered.com/api/appdetails?appids=${appId}&filters=categories`, { signal: AbortSignal.timeout(10_000) });
    const j: any = await r.json();
    const d = j?.[appId];
    if (!d?.success) return false; // jogo fora da loja (removido, região): sem como ter VAC listado
    return (d.data?.categories ?? []).some((c: any) => Number(c.id) === 8);
  } catch { return null; }
}

export class AnexadorOverlay {
  private tentados = new Set<number>(); // pids
  private avisados = new Set<string>();

  constructor(private db: Db, private niw: NiwInput, private resDir: string, private logDir: string, private vac: Vac = vacPelaLoja,
    private rodar: (exe: string, args: string[]) => Promise<string> = rodaIniciar) {}

  private log(chave: string, msg: string) {
    if (this.avisados.has(chave)) return;
    this.avisados.add(chave);
    console.log(`[overlay] ${msg}`);
  }

  private async temVac(appId: number): Promise<boolean | null> {
    const cache = this.db.getSetting<Record<string, boolean>>('overlayVac', {});
    if (appId in cache) return cache[appId];
    const v = await this.vac(appId);
    if (v !== null) this.db.setSetting('overlayVac', { ...cache, [appId]: v });
    return v;
  }

  /** Por que não entrar neste jogo (null = pode entrar). */
  async motivo(r: GameRow, exe: string): Promise<string | null> {
    if (this.niw.overlayJogo(Number(r.id)).modo === 'desligado') return 'overlay desligado neste jogo';
    if (!this.niw.overlayLigado(r)) return this.niw.modo(Number(r.id)) === 'desligado' ? 'Niw Input desligado neste jogo' : 'contador de FPS desligado';
    if (ehAjudante(exe)) return 'processo ajudante';
    const pastas = [dirname(exe), r.install_dir ? String(r.install_dir) : null].filter((x): x is string => !!x);
    if (pastas.some((p) => temAntiCheat(p))) return 'anti-cheat';
    const appId = Number(r.steam_appid ?? r.metadata_appid ?? 0);
    if (r.source === 'steam' || appId) {
      if (!appId) return 'jogo da Steam sem número';
      const v = await this.temVac(appId);
      if (v === null) return 'sem resposta da Steam sobre VAC';
      if (v) return 'jogo com VAC';
    }
    return null;
  }

  /** Chamado a cada foto do vigia, com os processos de cada jogo rodando. */
  private ocupado = false;

  async tick(porJogo: Map<number, RunningProcess[]>) {
    if (this.ocupado) return;
    this.ocupado = true;
    try { await this.passo(porJogo); } finally { this.ocupado = false; }
  }

  private async passo(porJogo: Map<number, RunningProcess[]>) {
    const vivos = new Set<number>();
    for (const [id, procs] of porJogo) {
      for (const p of procs) {
        vivos.add(p.pid);
        if (this.tentados.has(p.pid) || !p.path || !/\.exe$/i.test(p.path)) continue;
        const r = this.db.rawGame(id);
        if (!r) continue;
        const porque = await this.motivo(r, p.path);
        if (porque === 'sem resposta da Steam sobre VAC') continue; // tenta de novo na próxima foto
        this.tentados.add(p.pid);
        if (porque) { this.log(`${id}:${porque}`, `${r.name}: sem overlay (${porque})`); continue; }
        const pe = readPe(p.path);
        if (!pe || (pe.arch !== 'x64' && pe.arch !== 'x86')) continue;
        const iniciar = join(this.resDir, pe.arch, 'niwinput-iniciar.exe');
        if (!existsSync(iniciar)) continue;
        mkdirSync(this.logDir, { recursive: true });
        // contador visível e canto: o que o jogo guardou ("Abrir este jogo sempre assim") ou o padrão das Configurações
        const info = Object.entries({ ...this.niw.infoMenu(r), ...this.niw.ambienteOverlay(r) }).map(([k, v]) => `${k}=${v}`);
        const cfg = [`NIWINPUT_LOG=${join(this.logDir, `${id}.log`)}`, ...info].join('|');
        const out = await this.rodar(iniciar, ['--anexar', String(p.pid), cfg]).catch((e) => `erro=${e?.message ?? e}`);
        if (/erro=/.test(out)) this.log(`${id}:erro`, `${r.name}: ${out.match(/erro=(.*)/)?.[1]}`);
      }
    }
    for (const pid of this.tentados) if (!vivos.has(pid)) this.tentados.delete(pid);
  }
}

function rodaIniciar(exe: string, args: string[]): Promise<string> {
  return new Promise((ok) => {
    const p = spawn(exe, args, { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    p.once('error', (e) => ok(`erro=${e.message}`));
    p.once('exit', () => ok(out));
  });
}
