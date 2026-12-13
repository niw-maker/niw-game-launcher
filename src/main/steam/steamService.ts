// Junta a Steam principal, a Steam do launcher e a troca de conta numa interface só.
import { existsSync } from 'node:fs';
import { shell } from 'electron';
import type { SteamStatus } from '@shared/types';
import type { Db, GameRow } from '../db';
import type { LibraryService } from '../library/service';
import { launchRaw } from '../launch';
import { readLoginUsers } from './steamLibrary';
import { regGet } from './registry';
import type { AccountLauncher } from './accountLauncher';

export class SteamService {
  constructor(private db: Db, private lib: LibraryService, readonly accounts: AccountLauncher) {}

  get own() { return this.accounts.own; }

  /** Conta principal = a que entra sozinha na Steam principal (quando nada está trocado). */
  mainAccountName(): string | null {
    const st = this.accounts.active();
    const snap = st?.snapshot.find((e) => e.name === 'AutoLoginUser');
    if (snap) return snap.value?.data ?? null;
    return regGet('HKCU\\Software\\Valve\\Steam', 'AutoLoginUser')?.data ?? null;
  }

  status(): SteamStatus {
    const main = this.lib.steamPath();
    const mainUsers = main ? readLoginUsers(main) : [];
    const ownUsers = this.own.accounts();
    const chosen = this.lib.mainSteamAccount();
    const mainName = this.mainAccountName();
    const ids = new Set([...mainUsers.map((u) => u.steamId64), ...ownUsers.map((u) => u.steamId64)]);
    const counts = new Map<string, number>();
    // donas de jogos instalados: entram como contas do launcher mesmo sem login em nenhuma Steam
    // (ex.: a conta comprada do Onimusha), até o usuário tirar
    const firstGame = new Map<string, string>();
    for (const r of this.db.rawGames()) {
      const acc = (r.steam_account ?? r.steam_owner) as string | null;
      if (r.source === 'steam' && acc && !r.missing) {
        counts.set(acc, (counts.get(acc) ?? 0) + 1);
        if (!firstGame.has(acc)) firstGame.set(acc, String(r.name));
        ids.add(acc);
      }
    }
    const removed = new Set(this.db.getSetting<string[]>('contasForaDoLauncher', []));
    const st = this.accounts.active();
    return {
      mainSteamPath: main,
      mainAccount: mainName,
      ownDir: this.own.dir,
      ownPrepared: this.own.isPrepared(),
      ownBootstrapped: this.own.isBootstrapped(),
      busy: st ? { kind: st.kind, gameId: st.gameId, offline: st.offline } : null,
      mainChosen: !!chosen,
      accounts: [...ids].map((id) => {
        const o = ownUsers.find((u) => u.steamId64 === id);
        const m = mainUsers.find((u) => u.steamId64 === id);
        const info = o ?? m ?? { accountName: '', personaName: `Conta do ${firstGame.get(id) ?? id}` };
        // a escolha do usuário vale; antes de escolher, usa a conta que entra sozinha na Steam principal
        const isMain = chosen ? id === chosen : !!mainName && info.accountName.toLowerCase() === mainName.toLowerCase();
        return {
          steamId64: id,
          accountName: info.accountName,
          personaName: info.personaName,
          inOwnSteam: !!o,
          inMainSteam: !!m,
          isMainAccount: isMain,
          // contas do launcher: as logadas na Steam do launcher + as donas de jogos instalados (menos as tiradas)
          inLauncher: !isMain && !removed.has(id) && (!!o || (counts.get(id) ?? 0) > 0),
          games: counts.get(id) ?? 0,
        };
      }).sort((a, b) => Number(b.isMainAccount) - Number(a.isMainAccount) || b.games - a.games),
    };
  }

  /** Abre um jogo, trocando de conta quando ele é de outra conta. */
  async launch(r: GameRow, online: boolean): Promise<{ ok: boolean; message?: string; viaAccount?: boolean }> {
    const isSteam = r.source === 'steam' && r.steam_appid != null;
    if (!isSteam) return launchRaw(r);
    const appId = Number(r.steam_appid);
    const acc = ((r.steam_account ?? r.steam_owner) as string | null) ?? null;
    const main = this.lib.steamPath();
    const status = this.status();
    const info = acc ? status.accounts.find((a) => a.steamId64 === acc) : undefined;

    // jogo de conta extra que já está na Steam do launcher: troca sozinho
    if (acc && info?.inOwnSteam && !info.isMainAccount && main) {
      try {
        await this.accounts.launchGame({ gameId: Number(r.id), appId, steamId: acc, offline: !online, mainSteamPath: main });
        return { ok: true, viaAccount: true };
      } catch (e: any) {
        return { ok: false, message: String(e?.message ?? e) };
      }
    }
    if (this.accounts.active()) return { ok: false, message: 'A Steam do launcher está aberta em outra conta. Feche o jogo dela primeiro.' };
    // conta extra ainda não adicionada: usa o .bat do TcNo, se o Playnite tinha um
    const exe = r.exe_path as string | null;
    if (acc && info && !info.isMainAccount && exe && /\.bat$/i.test(exe) && existsSync(exe)) return launchRaw(r);
    await shell.openExternal(`steam://rungameid/${appId}`);
    if (acc && info && !info.isMainAccount) {
      return { ok: true, message: `Este jogo é da conta "${info.personaName || info.accountName}", que ainda não está na Steam do launcher. Adicione-a em Contas Steam para a troca automática.` };
    }
    return { ok: true };
  }
}
