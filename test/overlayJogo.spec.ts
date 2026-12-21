import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AnexadorOverlay } from '../src/main/controller/anexar';
import { CamadaVulkan } from '../src/main/controller/camadaVulkan';
import { NiwInput } from '../src/main/controller/niwInput';
import { iniciaCanoOverlay, type PedidoLembrar } from '../src/main/overlayCano';

const RES = join(__dirname, '..', 'resources', 'niwinput');
const TMP = join(__dirname, 'tmp', 'overlayJogo');

function fakeDb(jogos: any[] = []) {
  const s = new Map<string, unknown>();
  return {
    getSetting: <T>(k: string, d: T) => (s.has(k) ? (s.get(k) as T) : d), setSetting: (k: string, v: unknown) => { s.set(k, v); },
    rawGame: (id: number) => jogos.find((j) => j.id === id) ?? null, rawGames: () => jogos,
  } as any;
}

const L = { fps: true, pos: 3 as const, escala: true, quadros: true, fator: 1 as const };

describe('"Abrir este jogo sempre assim" e overlay por jogo', () => {
  rmSync(TMP, { recursive: true, force: true });
  const whoami = join(process.env.SystemRoot ?? 'C:/Windows', 'System32', 'whoami.exe');
  const pasta = (n: string, ac = false) => {
    const d = join(TMP, n); mkdirSync(d, { recursive: true });
    if (ac) mkdirSync(join(d, 'EasyAntiCheat'), { recursive: true });
    copyFileSync(whoami, join(d, 'jogo.exe')); return d;
  };
  const dLivre = pasta('Livre'), dAc = pasta('Ac', true);
  const livre = { id: 1, name: 'Livre', source: 'pasta', exe_path: join(dLivre, 'jogo.exe'), install_dir: dLivre } as any;
  const comAc = { id: 2, name: 'Anti-cheat', source: 'pasta', exe_path: join(dAc, 'jogo.exe'), install_dir: dAc } as any;

  it('o cano entende "lembra" (guardar, esquecer e pedido inválido)', async () => {
    const pedidos: PedidoLembrar[] = [];
    const nome = `\\\\.\\pipe\\niw-teste-lembra-${process.pid}`;
    const srv = iniciaCanoOverlay(async () => '', nome, undefined, undefined, (p) => pedidos.push(p));
    const manda = (linha: string) => new Promise<string>((ok, falha) => {
      const c = connect(nome, () => c.write(`${linha}\n`));
      let r = '';
      c.on('data', (d) => { r += d.toString('utf8'); });
      c.on('end', () => ok(r));
      c.on('error', falha);
    });
    expect(await manda('lembra 5 1 1 3 1 1 1')).toBe('ok\n');
    expect(await manda('lembra 5 0')).toBe('ok\n');
    expect(await manda('lembra 5 1 1 9 1 1 1')).toBe('Pedido desconhecido\n'); // canto fora de 0-3
    expect(await manda('lembra 5 1 1')).toBe('Pedido desconhecido\n');
    srv.close();
    expect(pedidos).toEqual([{ id: 5, lembrar: L }, { id: 5, lembrar: null }]);
  });

  it('wrap: modo do overlay, "sempre assim" e variáveis do ambiente', async () => {
    const n = new NiwInput(fakeDb(), RES, join(TMP, 'logs'));
    n.setPadrao('nenhum');
    // 'ligado' entra mesmo com o contador global desligado (contador escondido)
    expect(await n.wrap(livre, livre.exe_path, [], dLivre)).toBeNull();
    n.setOverlayModo(1, 'ligado');
    const w = (await n.wrap(livre, livre.exe_path, [], dLivre))!;
    expect(w.env).toMatchObject({ NIWINPUT_CONTROLE: '0', NIWINPUT_FPS: '0' });
    expect(w.env.NIWINPUT_LEMBRAR).toBeUndefined();
    expect(w.env.VK_ADD_IMPLICIT_LAYER_PATH).toContain('x64');
    // com "sempre assim": contador e canto do jogo, upscale com geração de quadros e fator
    n.setOverlayModo(1, 'padrao');
    n.setLembrar(1, L);
    const l = (await n.wrap(livre, livre.exe_path, [], dLivre))!;
    expect(l.env).toMatchObject({ NIWINPUT_FPS: '1', NIWINPUT_FPS_POS: '3', NIWINPUT_LEMBRAR: '1', NIWINPUT_ESCALA: '2', NIWINPUT_ESCALA_FATOR: '1' });
    n.setLembrar(1, { ...L, quadros: false });
    expect((await n.wrap(livre, livre.exe_path, [], dLivre))!.env.NIWINPUT_ESCALA).toBe('1');
    n.setLembrar(1, { ...L, escala: false, fps: false });
    expect((await n.wrap(livre, livre.exe_path, [], dLivre))!.env).toMatchObject({ NIWINPUT_ESCALA: '0', NIWINPUT_FPS: '0' });
    // desligado: não entra (sem o controle); com o controle ligado a DLL entra sem overlay e sem a camada Vulkan
    n.setOverlayModo(1, 'desligado');
    expect(await n.wrap(livre, livre.exe_path, [], dLivre)).toBeNull();
    n.setModo(1, 'ligado');
    const c = (await n.wrap(livre, livre.exe_path, [], dLivre))!;
    expect(c.env).toMatchObject({ NIWINPUT_CONTROLE: '1', NIWINPUT_OVERLAY: '0' });
    expect(String(c.env.VK_ADD_IMPLICIT_LAYER_PATH ?? '')).not.toContain(RES);
    // "ligado" não passa por cima do anti-cheat (sem controle, o launcher não entra)
    n.setOverlayModo(2, 'ligado');
    expect(await n.wrap(comAc, comAc.exe_path, [], dAc)).toBeNull();
    // esquecer volta ao padrão
    n.setLembrar(1, null); n.setOverlayModo(1, 'padrao');
    expect(n.overlayJogo(1)).toEqual({ modo: 'padrao', lembrar: null });
  });

  it('overlayLigado: padrão segue o contador global, o "sempre assim" e o Niw Input desligado', () => {
    const n = new NiwInput(fakeDb(), RES, join(TMP, 'logs'));
    expect(n.overlayLigado(livre)).toBe(false);
    n.setOverlay({ fps: true });
    expect(n.overlayLigado(livre)).toBe(true);
    n.setModo(1, 'desligado');
    expect(n.overlayLigado(livre)).toBe(false);
    n.setOverlayModo(1, 'ligado');
    expect(n.overlayLigado(livre)).toBe(true);
    n.setOverlayModo(1, 'desligado'); n.setModo(1, 'padrao');
    expect(n.overlayLigado(livre)).toBe(false);
    expect(n.overlayEstado(livre)).toMatchObject({ ligado: false, cfg: { modo: 'desligado' } });
  });

  it('anexar.motivo: segue os modos do overlay', async () => {
    const db = fakeDb([livre, comAc]);
    const niw = new NiwInput(db, RES, join(TMP, 'logs'));
    const a = new AnexadorOverlay(db, niw, RES, join(TMP, 'logs'), async () => false, async () => '');
    const exe = livre.exe_path;
    expect(await a.motivo(livre, exe)).toBe('contador de FPS desligado');
    niw.setOverlayModo(1, 'ligado');
    expect(await a.motivo(livre, exe)).toBeNull();
    niw.setOverlayModo(1, 'desligado'); niw.setOverlay({ fps: true });
    expect(await a.motivo(livre, exe)).toBe('overlay desligado neste jogo');
    niw.setOverlayModo(1, 'padrao'); niw.setLembrar(1, L);
    expect(await a.motivo(livre, exe)).toBeNull();
    niw.setModo(1, 'desligado');
    expect(await a.motivo(livre, exe)).toBe('Niw Input desligado neste jogo');
    niw.setOverlayModo(2, 'ligado');
    expect(await a.motivo(comAc, comAc.exe_path)).toBe('anti-cheat'); // vale sempre
  });

  it('anexar.passo: manda o contador, o canto e o "sempre assim" do jogo', async () => {
    const db = fakeDb([livre]);
    const niw = new NiwInput(db, RES, join(TMP, 'logs'));
    niw.setOverlay({ fps: true, pos: 0 });
    niw.setLembrar(1, { ...L, fps: false, pos: 2 });
    const rodados: string[][] = [];
    const a = new AnexadorOverlay(db, niw, RES, join(TMP, 'logs'), async () => false, async (_e, args) => { rodados.push(args); return 'anexado=1'; });
    await a.tick(new Map([[1, [{ pid: 77, name: 'jogo', path: livre.exe_path }]]]));
    const cfg = rodados[0][2].split('|');
    expect(cfg).toEqual(expect.arrayContaining(['NIWINPUT_FPS=0', 'NIWINPUT_FPS_POS=2', 'NIWINPUT_LEMBRAR=1', 'NIWINPUT_ESCALA=2', 'NIWINPUT_ESCALA_FATOR=1']));
  });

  it('camada Vulkan: 5º campo do jogo e registro com o contador global desligado', async () => {
    const jogos = [livre, comAc, { id: 3, name: 'Outro', source: 'pasta', install_dir: pasta('Outro') }];
    const db = fakeDb(jogos);
    const niw = new NiwInput(db, RES, join(TMP, 'logs'));
    const anex = new AnexadorOverlay(db, niw, RES, join(TMP, 'logs'), async () => false, async () => '');
    const chamadas: string[] = [];
    const reg = { poe: async () => { chamadas.push('poe'); }, tira: async () => { chamadas.push('tira'); } };
    const dest = join(TMP, 'vulkan');
    const c = new CamadaVulkan(db, niw, anex, RES, join(TMP, 'logs'), dest, reg);
    const jogosTxt = () => readFileSync(join(dest, 'jogos.txt'), 'utf8').split('\r\n');
    // nada liberado: sem registro
    await c.atualizar();
    expect(chamadas).toEqual(['tira', 'tira']);
    // um jogo "ligado" com o contador global desligado: registra, e o contador dele fica escondido
    niw.setOverlayModo(1, 'ligado');
    await c.atualizar();
    expect(chamadas.slice(2)).toEqual(['poe', 'poe']);
    expect(jogosTxt()).toContain('fps=0');
    expect(jogosTxt().filter((l) => l.startsWith('jogo='))).toEqual([`jogo=1|${dLivre}|0|Livre|0`]);
    // "sempre assim" com o contador visível vale para o jogo, mesmo com o global desligado
    niw.setOverlayModo(1, 'padrao'); niw.setLembrar(1, L);
    await c.atualizar();
    expect(jogosTxt().filter((l) => l.startsWith('jogo='))).toEqual([`jogo=1|${dLivre}|0|Livre|1`]);
    // global ligado: o jogo 3 entra com o campo do global; anti-cheat fica de fora
    niw.setOverlay({ fps: true }); niw.setOverlayModo(3, 'padrao');
    await c.atualizar();
    expect(jogosTxt().filter((l) => l.startsWith('jogo='))).toEqual([`jogo=1|${dLivre}|0|Livre|1`, `jogo=3|${join(TMP, 'Outro')}|0|Outro|1`]);
  });
});
