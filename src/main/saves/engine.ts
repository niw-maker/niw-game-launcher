// Motor de saves: backup depois de cada sessão, restauração antes de abrir e envio para a nuvem.
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SaveAlerta, SaveInfo, SaveVersion } from '@shared/types';
import type { Db, GameRow } from '../db';
import type { Remote } from '../cloud/remotes';
import { normalizeName } from '../library/names';
import { createSaveZip, exportRegistry, fingerprint, restoreSaveZip } from './archive';
import { locateSaves, type SaveFile, type SaveLocation } from './locate';
import type { ManifestStore } from './manifest';
import { detectarSave } from './detect';
import { ambientePadrao, nomesDoJogo } from '../uninstall';

/** Jogou pelo menos isso e o save conhecido não mudou: avisa que o repack pode salvar em outro lugar. */
const MIN_SESSAO_SUSPEITA = 5 * 60_000;

/** Versões guardadas no PC (as mais novas). */
export const KEEP_LOCAL = 15;

interface GameSaveState {
  lastFingerprint: string | null;
  lastBackup: string | null;
  /** remote id -> nomes já enviados */
  uploaded: Record<string, string[]>;
  /** Versões da nuvem que o usuário já recusou (escolheu manter a do PC). */
  dismissed?: string[];
  /** aviso de save (não encontrado / não mudou na última sessão) */
  alerta?: SaveAlerta | null;
  /** o usuário disse que o save conhecido está certo: não avisa mais "não mudou" */
  confiaNoSave?: boolean;
  /** o usuário disse que este jogo/programa não tem save: não avisa mais nada */
  semSave?: boolean;
}

export type ConflictChoice = 'nuvem' | 'local' | 'cancelar';

/** Nome do pacote: data/hora UTC (ordena certo em qualquer PC) + começo da impressão digital. */
export function versionName(createdAt: number, fp: string, tag = ''): string {
  const d = new Date(createdAt).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `${d}_${fp.slice(0, 8)}${tag}.zip`;
}

export function versionTime(name: string): number {
  const m = name.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})_/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0;
}

export function gameSaveDir(r: GameRow): string {
  const slug = normalizeName(String(r.name)).replace(/ /g, '-').slice(0, 60) || 'jogo';
  const appid = r.steam_appid ?? r.metadata_appid;
  return appid != null ? `${slug}-${appid}` : `${slug}-id${r.id}`;
}

export class SaveService extends EventEmitter {
  private pending = new Set<number>();
  private busy = new Set<number>();
  private retryTimer: NodeJS.Timeout | null = null;

  constructor(
    private db: Db,
    private manifest: ManifestStore,
    private root: string,
    readonly remotes: Remote[],
    private storeRoots: () => string[],
  ) {
    super();
    this.pending = new Set(db.getSetting<number[]>('savesPendentes', []));
  }

  private localDir(r: GameRow) { return join(this.root, gameSaveDir(r)); }

  private loadState(r: GameRow): GameSaveState {
    const f = join(this.localDir(r), 'estado.json');
    try { return { uploaded: {}, ...JSON.parse(readFileSync(f, 'utf8')) }; } catch { return { lastFingerprint: null, lastBackup: null, uploaded: {} }; }
  }

  private saveState(r: GameRow, s: GameSaveState) {
    mkdirSync(this.localDir(r), { recursive: true });
    writeFileSync(join(this.localDir(r), 'estado.json'), JSON.stringify(s, null, 2));
  }

  manualPaths(r: GameRow): string[] {
    try { return JSON.parse(String(r.save_paths ?? '[]')); } catch { return []; }
  }

  locate(r: GameRow): SaveLocation {
    const appId = r.steam_appid != null ? Number(r.steam_appid) : r.metadata_appid != null ? Number(r.metadata_appid) : null;
    const m = this.manifest.find(appId, String(r.name));
    return locateSaves(m, { installDir: (r.install_dir as string) ?? null, storeRoots: this.storeRoots(), steamAppId: appId }, this.manualPaths(r));
  }

  private liveState(r: GameRow) {
    const loc = this.locate(r);
    const reg = loc.registry.map((k) => ({ key: k, text: exportRegistry(k) }));
    const present = reg.filter((x): x is { key: string; text: string } => x.text != null);
    return { loc, reg: present, fp: loc.files.length || present.length ? fingerprint(loc.files, present.map((x) => x.text)) : null };
  }

  localVersions(r: GameRow): string[] {
    const dir = this.localDir(r);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith('.zip')).sort();
  }

  /** Faz um pacote se o save mudou desde o último. */
  async backup(r: GameRow, tag = ''): Promise<{ status: 'feito' | 'sem-mudanca' | 'sem-save'; name?: string }> {
    const id = Number(r.id);
    if (this.busy.has(id)) return { status: 'sem-mudanca' };
    this.busy.add(id);
    try {
      const { loc, reg, fp } = this.liveState(r);
      if (!fp) return { status: 'sem-save' };
      const st = this.loadState(r);
      if (st.lastFingerprint === fp && !tag) return { status: 'sem-mudanca' };
      const name = versionName(Date.now(), fp, tag);
      await createSaveZip(join(this.localDir(r), name), String(r.name), loc.files, reg, fp);
      st.lastFingerprint = fp;
      st.lastBackup = name;
      this.saveState(r, st);
      this.prune(r);
      this.emit('changed', id);
      return { status: 'feito', name };
    } finally {
      this.busy.delete(id);
    }
  }

  private prune(r: GameRow) {
    // as versões trazidas do Ludusavi nunca são apagadas (são o histórico antigo do usuário)
    const list = this.localVersions(r).filter((n) => !n.includes('_ludusavi'));
    for (const old of list.slice(0, Math.max(0, list.length - KEEP_LOCAL))) rmSync(join(this.localDir(r), old), { force: true });
  }

  /**
   * Guarda como versão um save que veio de fora (backup do Ludusavi).
   * O nome é fixo pela data e pelo conteúdo, então importar de novo não duplica.
   */
  async addExternalVersion(r: GameRow, createdAt: number, files: SaveFile[], registryText: string | null, tag: string): Promise<{ name: string; created: boolean }> {
    const reg = registryText ? [{ key: 'ludusavi', text: registryText }] : [];
    const fp = fingerprint(files, reg.map((x) => x.text));
    const name = versionName(createdAt, fp, tag);
    const dest = join(this.localDir(r), name);
    if (existsSync(dest)) return { name, created: false };
    await createSaveZip(dest, String(r.name), files, reg, fp);
    this.emit('changed', Number(r.id));
    return { name, created: true };
  }

  /** Envia para cada destino as versões que ele ainda não tem. */
  async upload(r: GameRow): Promise<string[]> {
    const errors: string[] = [];
    const dir = gameSaveDir(r);
    const st = this.loadState(r);
    const locals = this.localVersions(r);
    if (!locals.length) return errors;
    for (const remote of this.remotes.filter((x) => x.configured())) {
      try {
        const have = new Set((await remote.list(dir)).map((f) => f.name));
        for (const name of locals) {
          if (have.has(name)) continue;
          await remote.upload(dir, join(this.localDir(r), name), name);
        }
        st.uploaded[remote.id] = [...new Set([...(st.uploaded[remote.id] ?? []), ...locals])];
      } catch (e: any) {
        errors.push(`${remote.label}: ${e?.message ?? e}`);
      }
    }
    this.saveState(r, st);
    const id = Number(r.id);
    if (errors.length) this.pending.add(id); else this.pending.delete(id);
    this.db.setSetting('savesPendentes', [...this.pending]);
    this.scheduleRetry();
    this.emit('changed', id);
    return errors;
  }

  private scheduleRetry() {
    if (this.retryTimer || !this.pending.size) return;
    this.retryTimer = setTimeout(async () => {
      this.retryTimer = null;
      for (const id of [...this.pending]) {
        const r = this.db.rawGame(id);
        if (r) await this.upload(r).catch(() => undefined); else this.pending.delete(id);
      }
    }, 10 * 60_000);
  }

  retryPendingNow() {
    for (const id of [...this.pending]) {
      const r = this.db.rawGame(id);
      if (r) void this.upload(r).catch(() => undefined);
    }
  }

  /** Depois de cada sessão (pelo launcher ou por fora): backup + envio; sem save (ou save parado), avisa e procura. */
  async afterSession(r: GameRow) {
    const res = await this.backup(r);
    const sessao = this.db.sessions(Number(r.id))[0];
    const dur = sessao ? sessao.end - sessao.start : 0;
    const st = this.loadState(r);
    // vale também para jogos da Steam (o Lucas quer todo save no Drive e no servidor, sem depender da Steam Cloud);
    // "não tem save" desliga o aviso
    const avisa = !st.semSave;
    if (avisa && (res.status === 'sem-save' || (res.status === 'sem-mudanca' && dur >= MIN_SESSAO_SUSPEITA && !st.confiaNoSave))) {
      const tipo = res.status === 'sem-save' ? 'nao-encontrado' : 'nao-mudou';
      const conhecidas = this.locate(r).patterns.map((p) => p.toLowerCase());
      const sugestoes = sessao ? (await this.sugerir(r, sessao.start, sessao.end)).filter((x) => !conhecidas.includes(x.pasta.toLowerCase())) : [];
      // "não mudou" sem nenhuma outra pasta alterada: provavelmente só não salvou nesta sessão
      if (tipo === 'nao-mudou' && !sugestoes.length) return;
      const alerta: SaveAlerta = { tipo, quando: Date.now(), minutos: Math.round(dur / 60_000), sugestoes };
      this.saveState(r, { ...this.loadState(r), alerta });
      this.emit('alerta', Number(r.id), alerta);
      this.emit('changed', Number(r.id));
      return;
    }
    if (st.alerta && res.status === 'feito') this.saveState(r, { ...this.loadState(r), alerta: null });
    if (res.status === 'feito') {
      const errs = await this.upload(r);
      const cloud = this.remotes.filter((x) => x.configured()).map((x) => x.label);
      this.emit('toast', errs.length ? `Save de ${r.name} guardado no PC; envio pendente (${errs[0]})`
        : cloud.length ? `Save de ${r.name} guardado (${cloud.join(' + ')})` : `Save de ${r.name} guardado no PC (configure a nuvem em Configurações)`);
    }
  }

  /** Pastas que o jogo alterou entre `desde` e `ate` (candidatas a pasta do save). */
  async sugerir(r: GameRow, desde: number, ate: number) {
    const a = ambientePadrao();
    const pastaJogo = (r.install_dir as string) ?? null;
    return detectarSave({
      // + Steam\userdata (onde ficam os saves da Steam Cloud dos jogos da Steam)
      raizes: [a.appData, a.localAppData, a.localLow, a.documents, a.savedGames, join(a.publicDir, 'Documents'), join(a.programData, 'Steam'),
        ...this.storeRoots().map((s) => join(s, 'userdata'))],
      pastaJogo, desde, ate,
      nomes: nomesDoJogo({ nome: String(r.name), fonte: String(r.source), pasta: pastaJogo, exe: (r.exe_path as string) ?? null, steamAppId: null, saves: [], savesRegistro: [] }).nomes,
    });
  }

  /** Procura de novo pela última sessão (botão "Procurar o save"). */
  async procurarSave(r: GameRow): Promise<SaveAlerta | null> {
    const sessao = this.db.sessions(Number(r.id))[0];
    const loc = this.locate(r);
    const tipo = loc.files.length || loc.registry.length ? 'nao-mudou' : 'nao-encontrado';
    const conhecidas = loc.patterns.map((p) => p.toLowerCase());
    const sugestoes = sessao ? (await this.sugerir(r, sessao.start, sessao.end)).filter((x) => !conhecidas.includes(x.pasta.toLowerCase())) : [];
    const alerta: SaveAlerta = { tipo, quando: Date.now(), minutos: sessao ? Math.round((sessao.end - sessao.start) / 60_000) : 0, sugestoes };
    this.saveState(r, { ...this.loadState(r), alerta });
    return alerta;
  }

  /** O usuário confirmou a pasta do save: passa a valer e já faz o backup. */
  confirmarPasta(r: GameRow, pasta: string) {
    const lista = [...new Set([...this.manualPaths(r), pasta])];
    this.db.patchRaw(Number(r.id), { save_paths: JSON.stringify(lista) });
    this.saveState(r, { ...this.loadState(r), alerta: null });
  }

  /** Jogos com aviso de save guardado (para a marca nas capas). */
  alertas(): number[] {
    return this.db.rawGames().filter((r) => { if (r.missing) return false; const st = this.loadState(r); return !!st.alerta && !st.semSave; }).map((r) => Number(r.id));
  }

  /** "Está certo assim": o save conhecido é o certo, não avisa mais que ele não mudou. */
  ignorarAlerta(r: GameRow, semSave = false) {
    const st = this.loadState(r);
    this.saveState(r, { ...st, alerta: null, confiaNoSave: true, semSave: semSave || st.semSave });
  }

  /** Antes de abrir: traz da nuvem se lá tiver uma versão mais nova. */
  async beforeLaunch(r: GameRow, ask: (msg: string) => Promise<ConflictChoice>): Promise<boolean> {
    const remotes = this.remotes.filter((x) => x.configured());
    if (!remotes.length) return true;
    const dir = gameSaveDir(r);
    const st = this.loadState(r);
    const locals = this.localVersions(r);
    const newestLocal = locals[locals.length - 1] ?? null;
    let newestRemote: { name: string; remote: Remote } | null = null;
    for (const remote of remotes) {
      try {
        for (const f of await remote.list(dir)) {
          if (!newestRemote || versionTime(f.name) > versionTime(newestRemote.name)) newestRemote = { name: f.name, remote };
        }
      } catch { /* sem rede: segue com o que tem */ }
    }
    if (!newestRemote || (newestLocal && versionTime(newestRemote.name) <= versionTime(newestLocal))) return true;
    if (newestRemote.name.slice(16, 24) === st.lastFingerprint?.slice(0, 8)) return true; // mesmo save
    if (st.dismissed?.includes(newestRemote.name)) return true;

    const { fp: liveFp } = this.liveState(r);
    const changedHere = liveFp != null && liveFp !== st.lastFingerprint;
    if (changedHere) {
      const choice = await ask(
        `O save de "${r.name}" mudou neste PC e também existe uma versão mais nova na nuvem (${new Date(versionTime(newestRemote.name)).toLocaleString('pt-BR')}).\n\nQual você quer usar? A outra fica guardada no histórico.`,
      );
      if (choice === 'cancelar') return false;
      if (choice === 'local') {
        await this.backup(r);
        const s2 = this.loadState(r);
        s2.dismissed = [...(s2.dismissed ?? []), newestRemote.name].slice(-50);
        this.saveState(r, s2);
        void this.upload(r);
        return true;
      }
    }
    // guarda o que está no PC antes de trocar
    if (liveFp) await this.backup(r, '_antes-da-nuvem');
    const dest = join(this.localDir(r), newestRemote.name);
    if (!existsSync(dest)) await newestRemote.remote.download(dir, newestRemote.name, dest);
    await this.restoreVersion(r, newestRemote.name);
    this.emit('toast', `Save de ${r.name} trazido da nuvem (${newestRemote.remote.label})`);
    return true;
  }

  /** Restaura uma versão local (baixa antes se só existir na nuvem). */
  async restoreVersion(r: GameRow, name: string) {
    const dest = join(this.localDir(r), name);
    if (!existsSync(dest)) {
      const dir = gameSaveDir(r);
      let ok = false;
      for (const remote of this.remotes.filter((x) => x.configured())) {
        try {
          if ((await remote.list(dir)).some((f) => f.name === name)) { await remote.download(dir, name, dest); ok = true; break; }
        } catch { /* tenta o próximo */ }
      }
      if (!ok) throw new Error('Versão não encontrada no PC nem na nuvem');
    }
    await restoreSaveZip(dest);
    const st = this.loadState(r);
    st.lastFingerprint = this.liveState(r).fp;
    st.lastBackup = name;
    this.saveState(r, st);
    this.emit('changed', Number(r.id));
  }

  async info(r: GameRow, withRemote = true): Promise<SaveInfo> {
    const loc = this.locate(r);
    const st = this.loadState(r);
    const versions = new Map<string, SaveVersion>();
    for (const name of this.localVersions(r)) {
      versions.set(name, { name, createdAt: versionTime(name), size: statSync(join(this.localDir(r), name)).size, local: true, remotes: [] });
    }
    const remoteErrors: string[] = [];
    if (withRemote) {
      for (const remote of this.remotes.filter((x) => x.configured())) {
        try {
          for (const f of await remote.list(gameSaveDir(r))) {
            const v = versions.get(f.name) ?? { name: f.name, createdAt: versionTime(f.name), size: f.size, local: false, remotes: [] };
            v.remotes.push(remote.label);
            versions.set(f.name, v);
          }
        } catch (e: any) { remoteErrors.push(`${remote.label}: ${e?.message ?? e}`); }
      }
    }
    // sem save nenhum: o aviso vale sempre (mesmo sem sessão registrada)
    const semSave = !loc.files.length && !loc.registry.length;
    let alerta = st.semSave ? null : st.alerta ?? null;
    if (alerta?.tipo === 'nao-encontrado' && !semSave) alerta = null;
    if (!alerta && semSave && !st.semSave) alerta = { tipo: 'nao-encontrado', quando: 0, minutos: 0, sugestoes: [] };
    return {
      alerta,
      locations: loc.patterns,
      registry: loc.registry,
      fileCount: loc.files.length,
      totalBytes: loc.files.reduce((a, f) => a + f.size, 0),
      manualPaths: this.manualPaths(r),
      lastBackup: st.lastBackup,
      pendingUpload: this.pending.has(Number(r.id)),
      versions: [...versions.values()].sort((a, b) => b.createdAt - a.createdAt),
      remoteErrors,
      remotesConfigured: this.remotes.filter((x) => x.configured()).map((x) => x.label),
    };
  }
}
