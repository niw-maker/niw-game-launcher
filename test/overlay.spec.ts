import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NiwInput, temAntiCheat } from '../src/main/controller/niwInput';

const RES = join(__dirname, '..', 'resources', 'niwinput');
const TMP = join(__dirname, 'tmp', 'overlay');

function fakeDb() {
  const s = new Map<string, unknown>();
  return { getSetting: <T>(k: string, d: T) => (s.has(k) ? (s.get(k) as T) : d), setSetting: (k: string, v: unknown) => { s.set(k, v); } } as any;
}

describe('overlay de FPS', () => {
  rmSync(TMP, { recursive: true, force: true });
  const jogo = join(TMP, 'Jogo'), comAc = join(TMP, 'JogoAc');
  mkdirSync(jogo, { recursive: true }); mkdirSync(join(comAc, 'EasyAntiCheat'), { recursive: true });
  const whoami = join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'whoami.exe');
  copyFileSync(whoami, join(jogo, 'jogo.exe'));
  copyFileSync(whoami, join(comAc, 'jogo.exe'));

  it('detecta anti-cheat na pasta do jogo', () => {
    expect(temAntiCheat(comAc)).toBe(true);
    expect(temAntiCheat(jogo)).toBe(false);
  });

  it('entra só para o FPS quando o controle está desligado; respeita "desligado" e anti-cheat', async () => {
    const n = new NiwInput(fakeDb(), RES, join(TMP, 'logs'));
    n.setPadrao('nenhum');
    const r = { id: 1, source: 'pasta', exe_path: join(jogo, 'jogo.exe') } as any;
    expect(await n.wrap(r, r.exe_path, [], jogo)).toBeNull(); // nada ligado
    n.setOverlay({ fps: true, pos: 1 });
    const w = (await n.wrap(r, r.exe_path, [], jogo))!;
    expect(w.env).toMatchObject({ NIWINPUT_CONTROLE: '0', NIWINPUT_FPS: '1', NIWINPUT_FPS_POS: '1' });
    const ac = { id: 2, source: 'pasta', exe_path: join(comAc, 'jogo.exe') } as any;
    expect(await n.wrap(ac, ac.exe_path, [], comAc)).toBeNull();
    n.setModo(1, 'desligado');
    expect(await n.wrap(r, r.exe_path, [], jogo)).toBeNull();
    n.setModo(1, 'ligado');
    expect((await n.wrap(r, r.exe_path, [], jogo))!.env).toMatchObject({ NIWINPUT_CONTROLE: '1', NIWINPUT_FPS: '1' });
  });

  // jogo de teste em Direct3D 9, 11, 12 e OpenGL (native/niwinput/teste_overlay.c), aberto com o overlay: o quadro tem que sair com o contador
  const teste = process.env.NIWGL_TESTE_OVERLAY; // caminho do teste_overlay.exe compilado
  const NOMES: Record<string, string> = { '9': 'Direct3D 9', gl: 'OpenGL', '11': 'Direct3D 11', '12': 'Direct3D 12' };
  for (const q of ['9', 'gl', '11', '12']) {
    it.skipIf(!teste || !existsSync(teste))(`desenha o contador no ${NOMES[q]}`, () => {
      const foto = join(TMP, `foto${q}.bmp`), log = join(TMP, `log${q}.txt`);
      execFileSync(join(RES, 'x64', 'niwinput-iniciar.exe'), ['--esperar', '--', teste!, q, '5'], {
        env: { ...process.env, NIWINPUT_LOG: log, NIWINPUT_FPS: '1', NIWINPUT_CONTROLE: '0', NIWINPUT_OVERLAY_FOTO: foto }, timeout: 30_000,
      });
      expect(readFileSync(log, 'utf8')).toContain(`desenhando no ${NOMES[q]}`);
      // canto superior esquerdo escuro (fundo do contador) e o meio da tela no azul do jogo
      const b = readFileSync(foto), larg = b.readInt32LE(18), px = (x: number, y: number) => { const o = 54 + (y * larg + x) * 4; return [b[o + 2], b[o + 1], b[o]]; };
      const canto = px(12, 12), meio = px(640, 360);
      expect(canto[2]).toBeLessThan(100);
      expect(meio[2]).toBeGreaterThan(150);
    });
  }
});

// Vulkan: a camada niwvk só entra em processos sem administrador (o loader do Vulkan ignora as variáveis
// quando está elevado), então este teste só roda num terminal comum
function elevado(): boolean { try { execFileSync('net', ['session'], { stdio: 'ignore' }); return true; } catch { return false; } }
describe('overlay de FPS no Vulkan', () => {
  const teste = process.env.NIWGL_TESTE_OVERLAY;
  it.skipIf(!teste || !existsSync(teste) || elevado())('a camada desenha e a DLL não desenha por cima (NVIDIA apresenta Vulkan pela DXGI)', () => {
    const foto = join(TMP, 'fotovk.bmp'), log = join(TMP, 'logvk.txt');
    rmSync(log, { force: true });
    execFileSync(join(RES, 'x64', 'niwinput-iniciar.exe'), ['--esperar', '--', teste!, 'vk', '5'], {
      env: { ...process.env, VK_ADD_IMPLICIT_LAYER_PATH: join(RES, 'x64'), NIWINPUT_LOG: log, NIWINPUT_FPS: '1', NIWINPUT_CONTROLE: '0', NIWINPUT_OVERLAY_FOTO: foto }, timeout: 30_000,
    });
    const txt = readFileSync(log, 'utf8');
    expect(txt).toContain('desenhando no Vulkan');
    expect(txt).not.toContain('desenhando no Direct3D');
  });
});

describe('jogo DirectX 11 que carrega o Vulkan só para consultar a placa (Unity)', () => {
  const teste = process.env.NIWGL_TESTE_OVERLAY;
  it.skipIf(!teste || !existsSync(teste) || elevado())('a DLL continua desenhando: a camada carregada sem desenhar não tira a vez dela', () => {
    const log = join(TMP, 'log11vk.txt');
    rmSync(log, { force: true });
    execFileSync(join(RES, 'x64', 'niwinput-iniciar.exe'), ['--esperar', '--', teste!, '11vk', '5'], {
      env: { ...process.env, VK_ADD_IMPLICIT_LAYER_PATH: join(RES, 'x64'), NIWINPUT_LOG: log, NIWINPUT_FPS: '1', NIWINPUT_CONTROLE: '0', NIWINPUT_OVERLAY_FOTO: join(TMP, 'foto11vk.bmp') }, timeout: 30_000,
    });
    expect(readFileSync(log, 'utf8')).toContain('desenhando no Direct3D 11');
  });
});
