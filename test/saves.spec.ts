import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Db } from '../src/main/db';
import type { Remote, RemoteFile } from '../src/main/cloud/remotes';
import { expandGlob, expandPlaceholders, locateSaves } from '../src/main/saves/locate';
import { createSaveZip, readSaveMeta, restoreSaveZip, fingerprint } from '../src/main/saves/archive';
import { SaveService, gameSaveDir, versionName, versionTime } from '../src/main/saves/engine';
import type { ManifestGame } from '../src/main/saves/manifest';

const TMP = join(__dirname, 'tmp', 'saves');
const HOME = join(TMP, 'home');
const env = {
  home: HOME,
  appData: join(HOME, 'AppData', 'Roaming'),
  localAppData: join(HOME, 'AppData', 'Local'),
  documents: join(HOME, 'Documents'),
  public: join(TMP, 'Public'),
  programData: join(TMP, 'ProgramData'),
  winDir: join(TMP, 'Windows'),
};

function write(p: string, content: string, mtime?: number) {
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, content);
  if (mtime) utimesSync(p, mtime / 1000, mtime / 1000);
}

/** Nuvem de mentira, em memória. */
class FakeRemote implements Remote {
  readonly id = 'niwzinn' as const;
  readonly label = 'Nuvem falsa';
  files = new Map<string, Buffer>();
  online = true;
  configured() { return true; }
  private check() { if (!this.online) throw new Error('sem rede'); }
  async list(dir: string): Promise<RemoteFile[]> {
    this.check();
    return [...this.files].filter(([k]) => k.startsWith(dir + '/')).map(([k, v]) => ({ name: k.slice(dir.length + 1), size: v.length }));
  }
  async upload(dir: string, local: string, name: string) { this.check(); this.files.set(`${dir}/${name}`, readFileSync(local)); }
  async download(dir: string, name: string, dest: string) { this.check(); mkdirSync(join(dest, '..'), { recursive: true }); writeFileSync(dest, this.files.get(`${dir}/${name}`)!); }
  async test() { return 'ok'; }
}

const HADES: ManifestGame = {
  name: 'Hades', steamId: 1145360, steamExtra: [], installDirs: ['Hades'],
  files: [{ path: '<winDocuments>/Saved Games/Hades', tags: ['save'], when: [] }, { path: '<base>/*.sav', tags: ['save'], when: [] }],
  registry: [],
};

beforeEach(() => rmSync(TMP, { recursive: true, force: true }));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('onde ficam os saves', () => {
  it('expande variáveis e globs', () => {
    expect(expandPlaceholders('<winDocuments>/Saved Games/Hades', { installDir: null, storeRoots: [], steamAppId: null, env })).toBe(join(HOME, 'Documents', 'Saved Games', 'Hades'));
    expect(expandPlaceholders('<xdgData>/x', { installDir: null, storeRoots: [], steamAppId: null, env })).toBeNull();
    expect(expandPlaceholders('<base>/x', { installDir: null, storeRoots: [], steamAppId: null, env })).toBeNull();
    write(join(TMP, 'g', 'a', 'save1.sav'), '1');
    write(join(TMP, 'g', 'b', 'save2.sav'), '2');
    expect(expandGlob(join(TMP, 'g', '*', '*.sav')).sort()).toEqual([join(TMP, 'g', 'a', 'save1.sav'), join(TMP, 'g', 'b', 'save2.sav')]);
  });

  it('acha save do manifesto, da pasta do jogo e do emulador do repack', () => {
    const install = join(TMP, 'Jogos', 'Hades');
    write(join(HOME, 'Documents', 'Saved Games', 'Hades', 'Profile1.sav'), 'perfil');
    write(join(install, 'slot.sav'), 'slot');
    write(join(install, 'Hades.exe'), 'exe');
    write(join(HOME, 'AppData', 'Roaming', 'Goldberg SteamEmu Saves', '1145360', 'remote', 'x.dat'), 'emu');
    const loc = locateSaves(HADES, { installDir: install, storeRoots: [], steamAppId: 1145360, env });
    const names = loc.files.map((f) => f.path.split(/[\\/]/).pop()).sort();
    expect(names).toEqual(['Profile1.sav', 'slot.sav', 'x.dat']);
    expect(loc.files.some((f) => f.path.endsWith('Hades.exe'))).toBe(false);
  });

  it('nunca pega pastas inteiras do sistema', () => {
    write(join(HOME, 'Documents', 'qualquer.txt'), 'x');
    const g: ManifestGame = { ...HADES, files: [{ path: '<winDocuments>', tags: [], when: [] }] };
    expect(locateSaves(g, { installDir: null, storeRoots: [], steamAppId: null, env }).files).toHaveLength(0);
  });
});

describe('pacote de save', () => {
  it('ida e volta com data dos arquivos preservada', async () => {
    const f1 = join(HOME, 'Documents', 'Saved Games', 'Hades', 'Profile1.sav');
    write(f1, 'progresso 1', 1_700_000_000_000);
    const files = [{ path: f1, size: 11, mtimeMs: 1_700_000_000_000 }];
    const zip = join(TMP, 'out', 'v1.zip');
    const meta = await createSaveZip(zip, 'Hades', files, [], fingerprint(files, []));
    expect((await readSaveMeta(zip)).files[0].path).toBe(f1);
    writeFileSync(f1, 'estragado');
    await restoreSaveZip(zip);
    expect(readFileSync(f1, 'utf8')).toBe('progresso 1');
    expect(meta.fingerprint).toHaveLength(40);
  });

  it('nome da versão ordena por data e guarda a impressão digital', () => {
    const t = Date.UTC(2026, 11, 12, 3, 4, 5);
    const n = versionName(t, 'abcdef1234');
    expect(n).toBe('20261212-030405_abcdef12.zip');
    expect(versionTime(n)).toBe(t);
  });
});

describe('motor de saves', () => {
  function setup() {
    const db = new Db(':memory:');
    const install = join(TMP, 'Jogos', 'Hades');
    write(join(install, 'Hades.exe'), 'exe');
    const id = db.insertGame({ name: 'Hades', source: 'pasta', installDir: install, exePath: join(install, 'Hades.exe') });
    db.patchRaw(id, { metadata_appid: 1145360 });
    const manifest = { find: () => HADES } as any;
    const remote = new FakeRemote();
    const svc = new SaveService(db, manifest, join(TMP, 'dados'), [remote], () => []);
    // a localização usa o home real; aqui forçamos o home falso
    const orig = svc.locate.bind(svc);
    svc.locate = (r) => {
      void orig;
      return locateSaves(HADES, { installDir: String(r.install_dir), storeRoots: [], steamAppId: 1145360, env }, svc.manualPaths(r));
    };
    const save = join(HOME, 'Documents', 'Saved Games', 'Hades', 'Profile1.sav');
    return { db, id, svc, remote, save, row: () => db.rawGame(id)! };
  }

  it('backup só quando muda, e envio para a nuvem', async () => {
    const { svc, remote, save, row } = setup();
    expect((await svc.backup(row())).status).toBe('sem-save');
    write(save, 'v1', Date.now() - 60_000);
    expect((await svc.backup(row())).status).toBe('feito');
    expect((await svc.backup(row())).status).toBe('sem-mudanca');
    expect(await svc.upload(row())).toEqual([]);
    expect([...remote.files.keys()]).toHaveLength(1);
    expect([...remote.files.keys()][0].startsWith(gameSaveDir(row()) + '/')).toBe(true);
  });

  it('sem rede: fica pendente e envia depois', async () => {
    const { svc, remote, save, row } = setup();
    write(save, 'v1');
    await svc.backup(row());
    remote.online = false;
    expect((await svc.upload(row()))[0]).toMatch(/sem rede/);
    expect((await svc.info(row(), false)).pendingUpload).toBe(true);
    remote.online = true;
    expect(await svc.upload(row())).toEqual([]);
    expect((await svc.info(row(), false)).pendingUpload).toBe(false);
  });

  it('outro PC: traz da nuvem a versão mais nova antes de abrir', async () => {
    // PC 1 joga e envia
    const a = setup();
    write(a.save, 'progresso do PC 1', Date.now() - 120_000);
    await a.svc.backup(a.row());
    await a.svc.upload(a.row());
    // "PC 2": dados locais vazios, save antigo no disco, mesma nuvem
    rmSync(join(TMP, 'dados'), { recursive: true, force: true });
    write(a.save, 'progresso antigo', Date.now() - 999_000_000);
    const db2 = new Db(':memory:');
    const id2 = db2.insertGame({ name: 'Hades', source: 'pasta', installDir: String(a.row().install_dir) });
    db2.patchRaw(id2, { metadata_appid: 1145360 });
    const svc2 = new SaveService(db2, { find: () => HADES } as any, join(TMP, 'dados2'), [a.remote], () => []);
    svc2.locate = (r) => locateSaves(HADES, { installDir: String(r.install_dir), storeRoots: [], steamAppId: 1145360, env }, []);
    // o save antigo do PC 2 conta como "mudou aqui" (nunca teve backup): pergunta
    let asked = '';
    const ok = await svc2.beforeLaunch(db2.rawGame(id2)!, async (m) => { asked = m; return 'nuvem'; });
    expect(ok).toBe(true);
    expect(asked).toMatch(/mudou neste PC/);
    expect(readFileSync(a.save, 'utf8')).toBe('progresso do PC 1');
    // a versão antiga ficou guardada como cópia de segurança
    expect(readdirSync(join(TMP, 'dados2', gameSaveDir(db2.rawGame(id2)!))).some((f) => f.includes('_antes-da-nuvem'))).toBe(true);
  });

  it('nada mudou aqui: restaura da nuvem sem perguntar', async () => {
    const a = setup();
    write(a.save, 'v1', Date.now() - 300_000);
    await a.svc.backup(a.row());
    await a.svc.upload(a.row());
    // a nuvem recebe uma versão mais nova (de outro PC)
    const tmpSave = join(TMP, 'outro.zip');
    write(a.save, 'v2 do outro PC', Date.now() - 100_000);
    const files = [{ path: a.save, size: 14, mtimeMs: Date.now() - 100_000 }];
    await createSaveZip(tmpSave, 'Hades', files, [], 'f'.repeat(40));
    const newer = versionName(Date.now() + 60_000, 'f'.repeat(40));
    a.remote.files.set(`${gameSaveDir(a.row())}/${newer}`, readFileSync(tmpSave));
    // volta o disco para o v1 (igual ao último backup deste PC)
    const local = readdirSync(join(TMP, 'dados', gameSaveDir(a.row()))).find((f) => f.endsWith('.zip'))!;
    await restoreSaveZip(join(TMP, 'dados', gameSaveDir(a.row()), local));
    let asked = false;
    await a.svc.beforeLaunch(a.row(), async () => { asked = true; return 'cancelar'; });
    expect(asked).toBe(false);
    expect(readFileSync(a.save, 'utf8')).toBe('v2 do outro PC');
  });

  it('conflito: manter o deste PC não mexe no save', async () => {
    const a = setup();
    write(a.save, 'v1', Date.now() - 300_000);
    await a.svc.backup(a.row());
    a.remote.files.set(`${gameSaveDir(a.row())}/${versionName(Date.now() + 60_000, 'e'.repeat(40))}`, Buffer.from('x'));
    write(a.save, 'jogado aqui sem backup');
    const ok = await a.svc.beforeLaunch(a.row(), async () => 'local');
    expect(ok).toBe(true);
    expect(readFileSync(a.save, 'utf8')).toBe('jogado aqui sem backup');
    // a versão recusada não é oferecida de novo
    let again = false;
    expect(await a.svc.beforeLaunch(a.row(), async () => { again = true; return 'cancelar'; })).toBe(true);
    expect(again).toBe(false);
    expect(readFileSync(a.save, 'utf8')).toBe('jogado aqui sem backup');
    void copyFileSync; void existsSync;
  });
});
