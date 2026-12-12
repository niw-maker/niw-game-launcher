// A "Steam do launcher": uma cópia separada da Steam, só com as contas extras.
// A Steam principal do usuário continua com a conta dele; os arquivos dos jogos são compartilhados
// pelas pastas de biblioteca (libraryfolders.vdf).
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseVdf, stringifyVdf, vobj, vstr, type VdfObject } from './vdf';
import { readLibraryFolders, readLoginUsers, type SteamAccount } from './steamLibrary';

export class OwnSteam {
  constructor(readonly dir: string) {}

  get exe() { return join(this.dir, 'steam.exe'); }

  /** A cópia existe? */
  isPrepared(): boolean { return existsSync(this.exe); }

  /** Já baixou o cliente completo (primeira abertura concluída)? */
  isBootstrapped(): boolean { return existsSync(join(this.dir, 'steamclient64.dll')) || existsSync(join(this.dir, 'steamclient.dll')); }

  /** Copia o steam.exe da Steam principal; na primeira abertura ele baixa o resto sozinho. */
  prepare(mainSteamPath: string) {
    mkdirSync(this.dir, { recursive: true });
    if (!existsSync(this.exe)) copyFileSync(join(mainSteamPath, 'steam.exe'), this.exe);
  }

  accounts(): SteamAccount[] { return this.isPrepared() ? readLoginUsers(this.dir) : []; }

  private loginUsersFile() { return join(this.dir, 'config', 'loginusers.vdf'); }

  /**
   * Marca a conta para entrar sozinha e escolhe offline/online no loginusers.vdf.
   * Só pode ser chamado com a Steam do launcher fechada (ela regrava o arquivo ao sair).
   */
  setLoginFor(steamId64: string, offline: boolean) {
    const file = this.loginUsersFile();
    if (!existsSync(file)) throw new Error('A Steam do launcher ainda não tem contas');
    const root = parseVdf(readFileSync(file, 'utf8'));
    const users = vobj(root, 'users');
    if (!users || !vobj(users, steamId64)) throw new Error('Conta não encontrada na Steam do launcher');
    for (const [id, u] of Object.entries(users)) {
      if (typeof u !== 'object') continue;
      const me = id === steamId64;
      setKey(u, 'MostRecent', me ? '1' : '0');
      if (me) {
        setKey(u, 'RememberPassword', '1');
        setKey(u, 'AllowAutoLogin', '1');
        setKey(u, 'WantsOfflineMode', offline ? '1' : '0');
        setKey(u, 'SkipOfflineModeWarning', '1');
      }
    }
    writeFileSync(file, stringifyVdf(root));
  }

  removeAccount(steamId64: string) {
    const file = this.loginUsersFile();
    if (!existsSync(file)) return;
    const root = parseVdf(readFileSync(file, 'utf8'));
    const users = vobj(root, 'users');
    if (!users) return;
    const key = Object.keys(users).find((k) => k === steamId64);
    if (key) delete users[key];
    writeFileSync(file, stringifyVdf(root));
  }

  accountName(steamId64: string): string | null {
    return this.accounts().find((a) => a.steamId64 === steamId64)?.accountName ?? null;
  }

  /** Coloca as bibliotecas da Steam principal na Steam do launcher (sem baixar nada de novo). */
  syncLibraries(mainSteamPath: string) {
    const libs = readLibraryFolders(mainSteamPath);
    for (const file of [join(this.dir, 'steamapps', 'libraryfolders.vdf'), join(this.dir, 'config', 'libraryfolders.vdf')]) {
      let root: VdfObject = { libraryfolders: {} };
      if (existsSync(file)) {
        try { root = parseVdf(readFileSync(file, 'utf8')); } catch { /* recria */ }
      }
      const lf = (vobj(root, 'libraryfolders') ?? (root.libraryfolders = {})) as VdfObject;
      const have = new Set(Object.values(lf).filter((v): v is VdfObject => typeof v === 'object').map((v) => (vstr(v, 'path') ?? '').toLowerCase().replace(/\\\\/g, '\\')));
      const norm = (p: string) => p.toLowerCase();
      const wanted = [this.dir, ...libs];
      let next = Object.keys(lf).filter((k) => /^\d+$/.test(k)).length;
      for (const p of wanted) {
        if (have.has(norm(p))) continue;
        lf[String(next++)] = { path: p, label: '', contentid: '0', totalsize: '0', apps: {} };
        have.add(norm(p));
      }
      mkdirSync(join(file, '..'), { recursive: true });
      writeFileSync(file, stringifyVdf(root));
    }
  }
}

function setKey(obj: VdfObject, key: string, value: string) {
  const existing = Object.keys(obj).find((k) => k.toLowerCase() === key.toLowerCase());
  obj[existing ?? key] = value;
}

/** Lê o SteamID do `+s:<steamid>` de um .bat do TcNo Account Switcher. */
export function steamIdFromTcnoBat(text: string): string | null {
  const m = text.match(/\+s:(\d{17})/);
  return m ? m[1] : null;
}
