import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AnexadorOverlay, ehAjudante } from '../src/main/controller/anexar';
import { NiwInput } from '../src/main/controller/niwInput';

const RES = join(__dirname, '..', 'resources', 'niwinput');
const TMP = join(__dirname, 'tmp', 'anexar');

function fakeDb(jogos: Record<number, any>) {
  const s = new Map<string, unknown>();
  return {
    getSetting: <T>(k: string, d: T) => (s.has(k) ? (s.get(k) as T) : d), setSetting: (k: string, v: unknown) => { s.set(k, v); },
    rawGame: (id: number) => jogos[id] ?? null,
  } as any;
}

describe('overlay em jogos abertos por fora (Steam, atalho)', () => {
  rmSync(TMP, { recursive: true, force: true });
  const whoami = join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'whoami.exe');
  const pasta = (n: string, ac = false) => { const d = join(TMP, n); mkdirSync(d, { recursive: true }); if (ac) mkdirSync(join(d, 'BattlEye'), { recursive: true }); copyFileSync(whoami, join(d, 'jogo.exe')); return join(d, 'jogo.exe'); };
  const semVac = pasta('SemVac'), comVac = pasta('ComVac'), comAc = pasta('ComAc', true), repack = pasta('Repack');
  const jogos: Record<number, any> = {
    1: { id: 1, name: 'Sem VAC', source: 'steam', steam_appid: 100, install_dir: join(TMP, 'SemVac') },
    2: { id: 2, name: 'Com VAC', source: 'steam', steam_appid: 200, install_dir: join(TMP, 'ComVac') },
    3: { id: 3, name: 'Anti-cheat', source: 'steam', steam_appid: 300, install_dir: join(TMP, 'ComAc') },
    4: { id: 4, name: 'Repack', source: 'pasta', install_dir: join(TMP, 'Repack') },
  };

  it('reconhece processos ajudantes', () => {
    expect(ehAjudante('C:\\x\\UnityCrashHandler64.exe')).toBe(true);
    expect(ehAjudante('C:\\x\\EasyAntiCheat_EOS.exe')).toBe(true);
    expect(ehAjudante('C:\\x\\Cuphead.exe')).toBe(false);
  });

  it('entra só onde é seguro: sem VAC, sem anti-cheat, contador ligado, jogo não desligado', async () => {
    const db = fakeDb(jogos);
    const niw = new NiwInput(db, RES, join(TMP, 'logs'));
    let vacResp: boolean | null = null;
    const consultas: number[] = [];
    const rodados: string[][] = [];
    const a = new AnexadorOverlay(db, niw, RES, join(TMP, 'logs'), async (id) => { consultas.push(id); return id === 200 ? true : vacResp; }, async (_e, args) => { rodados.push(args); return 'anexado=1'; });
    const fotos = () => new Map([[1, [{ pid: 11, name: 'jogo', path: semVac }]], [2, [{ pid: 22, name: 'jogo', path: comVac }]], [3, [{ pid: 33, name: 'jogo', path: comAc }]], [4, [{ pid: 44, name: 'jogo', path: repack }, { pid: 45, name: 'x', path: join(TMP, 'Repack', 'UnityCrashHandler64.exe') }]]]);
    // contador desligado: nada
    await a.tick(fotos());
    expect(rodados).toEqual([]);
    niw.setOverlay({ fps: true, pos: 2 });
    // a Steam não respondeu sobre o VAC do jogo 1: espera a próxima foto
    const b = new AnexadorOverlay(db, niw, RES, join(TMP, 'logs'), async (id) => { consultas.push(id); return id === 200 ? true : vacResp; }, async (_e, args) => { rodados.push(args); return 'anexado=1'; });
    await b.tick(fotos());
    expect(rodados.map((x) => x[1])).toEqual(['44']); // só o repack
    vacResp = false;
    await b.tick(fotos());
    expect(rodados.map((x) => x[1])).toEqual(['44', '11']);
    expect(rodados[0][2]).toContain('NIWINPUT_FPS_POS=2');
    // cada processo uma vez só; o VAC fica guardado
    await b.tick(fotos());
    expect(rodados).toHaveLength(2);
    expect(consultas.filter((x) => x === 200)).toHaveLength(1);
    // "desligado" no jogo vale também aqui
    niw.setModo(1, 'desligado');
    await b.tick(new Map([[1, [{ pid: 12, name: 'jogo', path: semVac }]]]));
    expect(rodados).toHaveLength(2);
  });

  const teste = process.env.NIWGL_TESTE_OVERLAY;
  for (const [q, api] of [['11', 'Direct3D 11'], ['9', 'Direct3D 9']]) it.skipIf(!teste || !existsSync(teste))(`entra de verdade num jogo que abriu sozinho e desenha o contador (${api})`, async () => {
    const dir = join(TMP, `real${q}`);
    mkdirSync(dir, { recursive: true });
    const exe = join(dir, 'teste_overlay.exe');
    copyFileSync(teste!, exe);
    const db = fakeDb({ 9: { id: 9, name: 'Teste', source: 'pasta', install_dir: dir } });
    const niw = new NiwInput(db, RES, join(TMP, 'logs'));
    niw.setOverlay({ fps: true, pos: 0 });
    const p = spawn(exe, [q, '6'], { stdio: 'ignore' });
    await new Promise((ok) => setTimeout(ok, 1500));
    await new AnexadorOverlay(db, niw, RES, join(TMP, 'logs')).tick(new Map([[9, [{ pid: p.pid!, name: 'teste_overlay', path: exe }]]]));
    await new Promise((ok) => p.once('exit', ok));
    const log = readFileSync(join(TMP, 'logs', '9.log'), 'utf8'); rmSync(join(TMP, 'logs', '9.log'));
    expect(log).toContain('jogo já aberto');
    expect(log).toContain(`desenhando no ${api}`);
  }, 30_000);
});
