// Lista de jogos de cada conta Steam (a principal e as do launcher).
// Origens: login na loja da Steam numa janela do launcher (lista completa, a mesma que a loja usa para
// mostrar "Na biblioteca"), Playnite (conta principal), jogos instalados (LastOwner), jogos já abertos
// nesse PC (localconfig.vdf) e os .bat do TcNo.
import { BrowserWindow, session } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import type { Db } from '../db';
import { steamIdFromTcnoBat } from './ownSteam';
import { readAllPlaytime } from './steamLibrary';

const ASSET_BASE = 'https://shared.akamai.steamstatic.com/store_item_assets/';

export interface AccountGameRow { steamId: string; appId: number; name: string; origin: string }

export class AccountGames {
  constructor(private db: Db, private steamRoots: () => string[]) {}

  private upsert(steamId: string, appId: number, name: string, origin: string) {
    this.db.sql.prepare(`INSERT INTO account_games(steam_id, appid, name, origin, updated) VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(steam_id, appid) DO UPDATE SET name = CASE WHEN excluded.name NOT LIKE 'App %' THEN excluded.name ELSE account_games.name END, updated = excluded.updated`)
      .run(steamId, appId, name, origin, Date.now());
  }

  list(steamIds: string[]): AccountGameRow[] {
    if (!steamIds.length) return [];
    return (this.db.sql.prepare(`SELECT * FROM account_games WHERE steam_id IN (${steamIds.map(() => '?').join(',')}) ORDER BY name COLLATE NOCASE`).all(...steamIds) as any[])
      .map((r) => ({ steamId: String(r.steam_id), appId: Number(r.appid), name: String(r.name), origin: String(r.origin) }));
  }

  counts(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db.sql.prepare('SELECT steam_id, COUNT(*) AS n FROM account_games GROUP BY steam_id').all() as any[]) out[r.steam_id] = Number(r.n);
    return out;
  }

  /** O que dá para descobrir sem login: instalados, jogos já abertos neste PC e os .bat do TcNo. */
  syncLocal() {
    const names = new Map<number, string>();
    for (const r of this.db.rawGames()) {
      if (r.steam_appid != null) names.set(Number(r.steam_appid), String(r.name));
      const owner = (r.steam_account ?? r.steam_owner) as string | null;
      if (r.source === 'steam' && r.steam_appid != null && owner && !r.missing) this.upsert(owner, Number(r.steam_appid), String(r.name), 'instalado');
      // jogo que o Playnite abria por um .bat do TcNo: o .bat diz a conta
      const exe = r.exe_path as string | null;
      if (exe && /\.bat$/i.test(exe) && r.steam_appid != null && existsSync(exe)) {
        const id = steamIdFromTcnoBat(readFileSync(exe, 'utf8'));
        if (id) this.upsert(id, Number(r.steam_appid), String(r.name), 'tcno');
      }
    }
    for (const root of this.steamRoots()) {
      for (const [account, list] of readAllPlaytime(root)) {
        for (const p of list) this.upsert(account, p.appId, names.get(p.appId) ?? `App ${p.appId}`, 'jogado');
      }
    }
    void this.fillNames();
  }

  /** Completa nomes "App 123" pela loja da Steam. */
  async fillNames() {
    const missing = (this.db.sql.prepare("SELECT DISTINCT appid FROM account_games WHERE name LIKE 'App %'").all() as any[]).map((r) => Number(r.appid));
    for (let i = 0; i < missing.length; i += 50) {
      const input = { ids: missing.slice(i, i + 50).map((appid) => ({ appid })), context: { language: 'brazilian', country_code: 'BR' }, data_request: {} };
      try {
        const r = await fetch(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1?input_json=${encodeURIComponent(JSON.stringify(input))}`, { signal: AbortSignal.timeout(20_000) });
        const j: any = await r.json();
        for (const it of j.response?.store_items ?? []) {
          if (it.name) this.db.sql.prepare('UPDATE account_games SET name = ? WHERE appid = ?').run(it.name, it.appid ?? it.id);
        }
      } catch { /* sem internet: fica "App 123" */ }
    }
  }

  private partitions(): Record<string, string> { return this.db.getSetting<Record<string, string>>('steamWebSessions', {}); }

  /** Contas com login na loja guardado. */
  linked(): string[] { return Object.keys(this.partitions()); }

  private async readOwned(part: string): Promise<{ steamId: string | null; apps: number[] }> {
    const ses = session.fromPartition(part);
    const cookies = await ses.cookies.get({ url: 'https://store.steampowered.com', name: 'steamLoginSecure' });
    const steamId = cookies[0] ? decodeURIComponent(cookies[0].value).split('||')[0] : null;
    if (!steamId) return { steamId: null, apps: [] };
    const r = await ses.fetch(`https://store.steampowered.com/dynamicstore/userdata/?t=${Date.now()}`);
    const j: any = await r.json();
    return { steamId, apps: Array.isArray(j.rgOwnedApps) ? j.rgOwnedApps.map(Number) : [] };
  }

  private async saveOwned(steamId: string, apps: number[]) {
    // nomes: os que já sabemos + a loja da Steam para o resto
    const known = new Map<number, string>();
    for (const r of this.db.sql.prepare('SELECT appid, name FROM account_games').all() as any[]) if (!String(r.name).startsWith('App ')) known.set(Number(r.appid), String(r.name));
    for (const a of apps) this.upsert(steamId, a, known.get(a) ?? `App ${a}`, 'loja');
    await this.fillNames();
  }

  /**
   * Abre a página de login da loja da Steam numa janela do launcher (sessão separada por conta).
   * Quando o login termina, lê a lista de jogos da conta e fecha a janela.
   */
  login(parent: BrowserWindow | null): Promise<{ steamId: string; count: number }> {
    const part = `persist:steamweb-${Date.now()}`;
    return new Promise((ok, fail) => {
      const win = new BrowserWindow({
        width: 520, height: 760, parent: parent ?? undefined, modal: !!parent, title: 'Entrar na conta Steam',
        autoHideMenuBar: true, backgroundColor: '#171a21', webPreferences: { partition: part },
      });
      let done = false;
      const check = async () => {
        if (done) return;
        try {
          const r = await this.readOwned(part);
          if (!r.steamId || !r.apps.length) return;
          done = true;
          clearInterval(timer);
          const map = this.partitions();
          // uma sessão por conta: se a conta já tinha uma, fica a nova
          map[r.steamId] = part;
          this.db.setSetting('steamWebSessions', map);
          await this.saveOwned(r.steamId, r.apps);
          win.close();
          ok({ steamId: r.steamId, count: r.apps.length });
        } catch { /* ainda não terminou o login */ }
      };
      const timer = setInterval(() => void check(), 2000);
      win.on('closed', () => { clearInterval(timer); if (!done) fail(new Error('Janela fechada antes de terminar o login')); });
      void win.loadURL('https://store.steampowered.com/login/?redir=account%2F');
    });
  }

  /** Lê de novo a lista de uma conta com o login guardado. */
  async refresh(steamId: string): Promise<number> {
    const part = this.partitions()[steamId];
    if (!part) throw new Error('Essa conta ainda não entrou na loja pelo launcher');
    const r = await this.readOwned(part);
    if (!r.steamId || !r.apps.length) throw new Error('O login dessa conta expirou: entre de novo');
    await this.saveOwned(steamId, r.apps);
    return r.apps.length;
  }

  forget(steamId: string) {
    const map = this.partitions();
    const part = map[steamId];
    if (part) void session.fromPartition(part).clearStorageData();
    delete map[steamId];
    this.db.setSetting('steamWebSessions', map);
  }
}

export function headerUrl(appId: number) { return `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/header.jpg`; }
export { ASSET_BASE };
