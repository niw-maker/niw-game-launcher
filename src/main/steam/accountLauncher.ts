// Troca de conta: fecha a Steam principal, abre a Steam do launcher na conta dona do jogo
// (offline ou online) e, quando o jogo fecha, devolve tudo como estava.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunningProcess } from '../watcher/matcher';
import { normDir } from '../watcher/matcher';
import { OwnSteam } from './ownSteam';
import { regSet, restoreSnapshot, takeSnapshot, type RegSnapshotEntry } from './registry';

export interface AccountSessionState {
  kind: 'jogo' | 'login';
  gameId: number | null;
  appId: number | null;
  steamId: string | null;
  offline: boolean;
  mainWasRunning: boolean;
  mainSteamPath: string;
  snapshot: RegSnapshotEntry[];
  startedAt: number;
}

/** Tempo sem o jogo antes de fechar a Steam do launcher (alguns jogos reabrem sozinhos). */
const GAME_GONE_GRACE = 20_000;

export class AccountLauncher extends EventEmitter {
  private state: AccountSessionState | null = null;
  private procs: RunningProcess[] = [];
  private haveSnapshot = false;
  private ownSeen = false;
  private ownMissing = 0;
  private gameSeen = false;
  private gameGoneSince: number | null = null;
  private shuttingDown = false;

  constructor(
    readonly own: OwnSteam,
    private stateFile: string,
    private isGameRunning: (gameId: number) => boolean,
  ) {
    super();
    if (existsSync(stateFile)) {
      try { this.state = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { rmSync(stateFile, { force: true }); }
    }
  }

  active(): AccountSessionState | null { return this.state; }

  /** Recebe cada foto dos processos (do vigia). */
  onSnapshot(procs: RunningProcess[], now = Date.now()) {
    this.procs = procs;
    const first = !this.haveSnapshot;
    this.haveSnapshot = true;
    if (!this.state) return;
    const ownRunning = this.steamRunning(this.own.dir);
    if (first && !ownRunning) {
      // o launcher reabriu depois de cair e a Steam do launcher já fechou: só restaura
      void this.finish();
      return;
    }
    if (ownRunning) { this.ownSeen = true; this.ownMissing = 0; } else this.ownMissing++;
    // a Steam se reinicia sozinha quando se atualiza: só considera fechada depois de 3 fotos seguidas sem ela
    if (this.ownSeen && this.ownMissing >= 3 && !this.shuttingDown) { void this.finish(); return; }
    // a Steam do launcher nunca chegou a abrir
    if (!this.ownSeen && now - this.state.startedAt > 180_000 && !this.shuttingDown) { void this.finish(); return; }
    if (this.state.kind === 'jogo' && this.state.gameId != null) {
      if (this.isGameRunning(this.state.gameId)) { this.gameSeen = true; this.gameGoneSince = null; return; }
      if (!this.gameSeen) return;
      this.gameGoneSince ??= now;
      if (now - this.gameGoneSince >= GAME_GONE_GRACE && !this.shuttingDown) void this.closeOwnAndFinish();
    }
  }

  steamRunning(dir?: string): boolean {
    const d = dir ? normDir(dir) : null;
    return this.procs.some((p) => /^steam$/i.test(p.name) && (!d || (p.path && p.path.toLowerCase().startsWith(d))));
  }

  /** Espera até a condição ser verdadeira (as fotos chegam a cada 5 s). */
  private async waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (cond()) return true;
      await new Promise((ok) => setTimeout(ok, 1000));
    }
    return cond();
  }

  private async shutdown(exe: string, dir: string, timeoutMs = 60_000): Promise<boolean> {
    if (!this.steamRunning(dir)) return true;
    spawn(exe, ['-shutdown'], { detached: true, stdio: 'ignore' }).unref();
    // espera duas fotos seguidas sem a Steam
    return this.waitFor(() => !this.steamRunning(dir), timeoutMs);
  }

  private save() {
    if (this.state) writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2));
    else rmSync(this.stateFile, { force: true });
  }

  /** Prepara o terreno: fecha as Steams abertas e guarda o registro. */
  private async begin(kind: AccountSessionState['kind'], mainSteamPath: string, extra: Partial<AccountSessionState>) {
    if (!this.haveSnapshot) await this.waitFor(() => this.haveSnapshot, 15_000);
    if (this.state) throw new Error('A Steam do launcher já está em uso. Feche o jogo ou a Steam do launcher primeiro.');
    const mainWasRunning = this.steamRunning(mainSteamPath);
    if (mainWasRunning) {
      this.emit('status', 'Fechando a Steam principal…');
      if (!(await this.shutdown(join(mainSteamPath, 'steam.exe'), mainSteamPath))) throw new Error('A Steam principal não fechou. Feche-a e tente de novo.');
    }
    if (this.steamRunning()) {
      // sobrou outra Steam aberta (por exemplo a do launcher de uma vez anterior)
      if (!(await this.shutdown(this.own.exe, this.own.dir))) throw new Error('Existe outra Steam aberta que não fechou.');
    }
    this.state = {
      kind, gameId: null, appId: null, steamId: null, offline: true, ...extra,
      mainWasRunning, mainSteamPath, snapshot: takeSnapshot(), startedAt: Date.now(),
    };
    this.ownSeen = false;
    this.ownMissing = 0;
    this.gameSeen = false;
    this.gameGoneSince = null;
    this.shuttingDown = false;
    this.save();
  }

  async launchGame(opts: { gameId: number; appId: number; steamId: string; offline: boolean; mainSteamPath: string }) {
    const account = this.own.accountName(opts.steamId);
    if (!account) throw new Error('Esta conta ainda não foi adicionada à Steam do launcher.');
    await this.begin('jogo', opts.mainSteamPath, { gameId: opts.gameId, appId: opts.appId, steamId: opts.steamId, offline: opts.offline });
    try {
      this.own.syncLibraries(opts.mainSteamPath);
      this.own.setLoginFor(opts.steamId, opts.offline);
      regSet('HKCU\\Software\\Valve\\Steam', 'AutoLoginUser', { type: 'REG_SZ', data: account });
      regSet('HKCU\\Software\\Valve\\Steam', 'RememberPassword', { type: 'REG_DWORD', data: '1' });
      this.emit('status', `Abrindo a Steam na conta ${account} (${opts.offline ? 'offline' : 'online'})…`);
      spawn(this.own.exe, ['-silent', '-applaunch', String(opts.appId)], { cwd: this.own.dir, detached: true, stdio: 'ignore' }).unref();
    } catch (e) {
      await this.finish();
      throw e;
    }
  }

  /** Abre a Steam do launcher na tela de login, para entrar numa conta nova. */
  async openLogin(mainSteamPath: string) {
    await this.begin('login', mainSteamPath, {});
    try {
      this.own.syncLibraries(mainSteamPath);
      regSet('HKCU\\Software\\Valve\\Steam', 'AutoLoginUser', { type: 'REG_SZ', data: '' });
      spawn(this.own.exe, [], { cwd: this.own.dir, detached: true, stdio: 'ignore' }).unref();
    } catch (e) {
      await this.finish();
      throw e;
    }
  }

  private async closeOwnAndFinish() {
    this.shuttingDown = true;
    this.emit('status', 'Jogo fechado: fechando a Steam do launcher…');
    await this.shutdown(this.own.exe, this.own.dir, 90_000);
    await this.finish();
  }

  /** Devolve o registro e reabre a Steam principal se ela estava aberta. */
  async finish() {
    const st = this.state;
    if (!st) return;
    try { restoreSnapshot(st.snapshot); } catch (e) { console.error('[conta] restaurar registro', e); }
    this.state = null;
    this.save();
    if (st.mainWasRunning) {
      const exe = join(st.mainSteamPath, 'steam.exe');
      if (existsSync(exe)) spawn(exe, ['-silent'], { detached: true, stdio: 'ignore' }).unref();
    }
    this.shuttingDown = false;
    this.emit('finished', st);
  }
}
