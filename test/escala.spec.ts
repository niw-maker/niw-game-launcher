import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Escala, lePlacas, type Placa } from '../src/main/escala';
import { iniciaCanoOverlay, type PedidoEscala } from '../src/main/overlayCano';

const RES = join(__dirname, '..', 'resources', 'niwinput');
const TMP = join(__dirname, 'tmp', 'escala');
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

const SAIDA_REG = [
  'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0001',
  '    DriverDesc    REG_SZ    Intel(R) UHD Graphics 630',
  '',
  'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0002',
  '    DriverDesc    REG_SZ    NVIDIA GeForce RTX 3060',
  '    _User_Global_VAL_SuperResolution    REG_DWORD    0x4',
  '',
  'HKEY_LOCAL_MACHINE\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0002\\Settings',
  '    Algo    REG_SZ    x',
].join('\r\n');

describe('upscale com IA (Niw Escala)', () => {
  it('lê as placas e a opção da IA da NVIDIA no registro', () => {
    const p = lePlacas(SAIDA_REG);
    expect(p).toHaveLength(2);
    expect(p[1]).toMatchObject({ nome: 'NVIDIA GeForce RTX 3060', vsr: 4 });
    expect(p[1].chave.endsWith('\\0002')).toBe(true);
    expect(p[0].vsr).toBeNull();
  });

  // "cmd" faz o papel do niwescala: fica aberto até a entrada fechar (como o de verdade)
  const nova = (placas: Placa[][], respostas: boolean[], ligou: string[][]) => {
    let n = 0;
    return new Escala({
      exe: 'cmd.exe', logDir: TMP,
      placas: async () => placas[Math.min(n++, placas.length - 1)],
      pergunta: async () => respostas.shift() ?? false,
      ligaVsr: async (c) => { ligou.push(c); return true; },
    });
  };
  const rtx = (vsr: number | null): Placa => ({ chave: 'HKLM\\X\\0002', nome: 'NVIDIA GeForce RTX 3060', vsr });

  it('RTX com a IA ligada: modo ia, sem perguntar nada', async () => {
    const ligou: string[][] = [];
    const e = nova([[rtx(4)]], [], ligou);
    expect(await e.liga(1, 111)).toBe('ok ia');
    expect(await e.liga(1, 111)).toBe('ok ia'); // já aberto: não abre outro
    expect(e.ativos()).toEqual([111]);
    e.desliga(111);
    expect(ligou).toEqual([]);
  });

  it('RTX com a IA desligada: pergunta; aceitou → liga como administrador e usa a IA', async () => {
    const ligou: string[][] = [];
    const e = nova([[rtx(0)], [rtx(4)]], [true], ligou);
    expect(await e.liga(1, 222)).toBe('ok ia');
    expect(ligou).toEqual([['HKLM\\X\\0002']]);
    e.paraTudo();
  });

  it('recusou a pergunta ou não tem RTX: rede neural (Intel nova: super-resolução da Intel)', async () => {
    const ligou: string[][] = [];
    const e = nova([[rtx(null)]], [false], ligou);
    expect(await e.liga(1, 333)).toBe('ok rede');
    expect(ligou).toEqual([]);
    e.paraTudo();
    const s = nova([[{ chave: 'K', nome: 'Intel(R) UHD Graphics 630', vsr: null }]], [], ligou);
    expect(await s.liga(1, 444)).toBe('ok rede');
    const i = nova([[{ chave: 'K', nome: 'Intel(R) Arc(TM) A770 Graphics', vsr: null }]], [], ligou);
    expect(await i.liga(1, 555)).toBe('ok intel');
    i.paraTudo();
    s.paraTudo();
  });

  // processo falso: guarda os argumentos; ao fechar a entrada (stdin.end) sai depois de um tempo, como o niwescala de verdade
  const falso = () => {
    const abertos: { args: string[]; p: ChildProcess; saiu: boolean; fechando: boolean }[] = [];
    const f = { abertos, restauras: 0, codigo: 0, abre: (_exe: string, args: string[]) => {
      const p = new EventEmitter() as ChildProcess;
      const reg = { args, p, saiu: false, fechando: false };
      (p as any).stdin = { end: () => { if (reg.fechando || reg.saiu) return; reg.fechando = true; setTimeout(() => { reg.saiu = true; p.emit('exit', f.codigo); }, 80); } };
      (p as any).kill = () => { reg.saiu = true; p.emit('exit', 1); };
      abertos.push(reg);
      return p;
    } };
    return f;
  };
  const comFalso = (f: ReturnType<typeof falso>) => new Escala({
    exe: 'niwescala.exe', logDir: TMP, abre: f.abre, restaura: async () => { f.restauras++; },
    placas: async () => [{ chave: 'K', nome: 'Intel(R) UHD Graphics 630', vsr: null }], pergunta: async () => false,
  });

  it('geração de quadros: --quadros 2 vai no processo só quando pedido', async () => {
    const f = falso();
    const e = comFalso(f);
    await e.liga(1, 601, true);
    await e.liga(1, 602, false);
    await e.liga(1, 603); // sem o terceiro argumento = desligado
    expect(f.abertos[0].args).toEqual(expect.arrayContaining(['--quadros', '2']));
    expect(f.abertos[1].args).not.toContain('--quadros');
    expect(f.abertos[2].args).not.toContain('--quadros');
    e.paraTudo();
  });

  it('trocar a geração de quadros reinicia o processo, esperando o antigo sair; o mesmo valor não reinicia', async () => {
    const f = falso();
    const e = comFalso(f);
    expect(await e.liga(1, 700, false)).toBe('ok rede');
    expect(await e.liga(1, 700, false)).toBe('ok rede');
    expect(f.abertos).toHaveLength(1); // mesmo valor: nada novo
    expect(await e.liga(1, 700, true)).toBe('ok rede'); // modo mantido na troca
    expect(f.abertos).toHaveLength(2);
    expect(f.abertos[0].saiu).toBe(true); // o antigo já tinha saído quando o novo abriu
    expect(f.abertos[1].args).toEqual(expect.arrayContaining(['--quadros', '2']));
    expect(e.ativos()).toEqual([700]);
    expect(await e.liga(1, 700, true)).toBe('ok rede');
    expect(f.abertos).toHaveLength(2);
    e.paraTudo();
  });

  it('dois pedidos seguidos com valores diferentes: o último vence, sem processo duplicado', async () => {
    const f = falso();
    const e = comFalso(f);
    await e.liga(1, 800, false);
    const a = e.liga(1, 800, true);
    const b = e.liga(1, 800, false); // chega antes de o primeiro terminar
    await Promise.all([a, b]);
    const vivos = f.abertos.filter((x) => !x.saiu);
    expect(vivos).toHaveLength(1);
    expect(vivos[0].args).not.toContain('--quadros'); // o valor pedido por último
    const c = e.liga(1, 800, true);
    const d = e.liga(1, 800, true);
    await Promise.all([c, d]);
    const vivos2 = f.abertos.filter((x) => !x.saiu);
    expect(vivos2).toHaveLength(1);
    expect(vivos2[0].args).toEqual(expect.arrayContaining(['--quadros', '2']));
    e.paraTudo();
  });

  it('desligar durante um reinício: o upscale não volta sozinho', async () => {
    const f = falso();
    const e = comFalso(f);
    await e.liga(1, 810, false);
    const troca = e.liga(1, 810, true); // começa a reiniciar (espera o antigo sair)
    await esperar(10);
    expect(e.desliga(810)).toBe('ok');
    await troca;
    await esperar(150);
    expect(f.abertos.filter((x) => !x.saiu)).toHaveLength(0);
    expect(e.ativos()).toEqual([]);
  });

  it('desligar e ligar logo em seguida: o novo só abre depois de o antigo sair', async () => {
    const f = falso();
    const e = comFalso(f);
    await e.liga(1, 820, false);
    e.desliga(820);
    const r = await e.liga(1, 820, false);
    expect(r).toBe('ok rede');
    expect(f.abertos).toHaveLength(2);
    expect(f.abertos[0].saiu).toBe(true); // já tinha saído quando o novo abriu
    expect(f.abertos.filter((x) => !x.saiu)).toHaveLength(1);
    e.paraTudo();
  });

  it('o "--restaura" não roda quando a saída é parte de um reinício, e roda numa saída com erro normal', async () => {
    const f = falso();
    f.codigo = 1; // o niwescala sai com erro ao fechar
    const e = comFalso(f);
    await e.liga(1, 830, false);
    await e.liga(1, 830, true); // reinício
    expect(f.restauras).toBe(0);
    e.desliga(830);
    await esperar(200);
    expect(f.restauras).toBe(1);
  });

  it('o cano do overlay entende os pedidos do upscale', async () => {
    const pedidos: PedidoEscala[] = [];
    const nome = `\\\\.\\pipe\\niw-teste-escala-${process.pid}`;
    const srv = iniciaCanoOverlay(async () => '', nome, undefined, async (p) => { pedidos.push(p); return 'ok ia'; });
    const fala = (linha: string) => new Promise<string>((ok, falha) => {
      const c = connect(nome, () => c.write(linha));
      let r = ''; c.on('data', (d) => { r += d.toString('utf8'); }); c.on('end', () => ok(r)); c.on('error', falha);
    });
    expect(await fala('escala liga 7 1234\n')).toBe('ok ia\n');
    expect(await fala('escala liga 7 1234 1\n')).toBe('ok ia\n');
    expect(await fala('escala liga 7 1234 0\n')).toBe('ok ia\n');
    expect(await fala('escala desliga 1234\n')).toBe('ok ia\n');
    srv.close();
    expect(pedidos).toEqual([
      { liga: true, id: 7, pid: 1234, quadros: false }, { liga: true, id: 7, pid: 1234, quadros: true },
      { liga: true, id: 7, pid: 1234, quadros: false }, { liga: false, pid: 1234 },
    ]);
  });

  // o niwescala de verdade num "jogo" de teste, com a saída fora da tela (não aparece nem mexe no mouse)
  const jogo = process.env.NIWGL_TESTE_ESCALA; // caminho do teste_jogo.exe (native/niwescala/teste_jogo.cpp)
  const imagem = process.env.NIWGL_TESTE_ESCALA_IMG;
  it.skipIf(!jogo || !existsSync(jogo) || !imagem || !existsSync(join(RES, 'x64', 'niwescala.exe')))('abre o Niw Escala para o jogo e fecha quando o menu desliga', async () => {
    rmSync(TMP, { recursive: true, force: true }); mkdirSync(TMP, { recursive: true });
    const j = spawn(jogo!, [imagem!, '8'], { stdio: 'ignore' });
    await esperar(1500);
    const e = new Escala({ exe: join(RES, 'x64', 'niwescala.exe'), logDir: TMP, pergunta: async () => false, extra: ['--saida', '-6000,0,1280,720'] });
    const r = await e.liga(5, j.pid!);
    expect(r).toMatch(/^ok (ia|intel|rede)$/);
    await esperar(3000);
    e.desliga(j.pid!);
    await esperar(1500);
    j.kill();
    const log = readFileSync(join(TMP, 'escala-5.log'), 'utf8');
    expect(log).toContain('capturando a janela do jogo');
    expect(log).toMatch(/aumentado para 1280x720/);
    expect(log).toContain('parado pelo launcher');
  }, 30_000);

  // menu do jogo de teste: clique na chave do upscale → a DLL pede ao launcher pelo cano
  const teste = process.env.NIWGL_TESTE_OVERLAY;
  it.skipIf(!teste || !existsSync(teste))('a chave do upscale no menu pede ao launcher com o id do jogo e o processo', async () => {
    mkdirSync(TMP, { recursive: true });
    const nome = `\\\\.\\pipe\\niw-teste-escala-menu-${process.pid}`;
    const pedidos: PedidoEscala[] = [];
    const srv = iniciaCanoOverlay(async () => '', nome, undefined, async (p) => { pedidos.push(p); return 'ok comum'; });
    const log = join(TMP, 'menu.txt'); rmSync(log, { force: true });
    // botões: 0 FPS, 1-4 cantos, 5 backup, 6 chave do upscale
    const p = spawn(join(RES, 'x64', 'niwinput-iniciar.exe'), ['--esperar', '--', teste!, '11', '6'], {
      env: { ...process.env, NIWINPUT_LOG: log, NIWINPUT_FPS: '1', NIWINPUT_CONTROLE: '0', NIWINPUT_MENU: '1', NIWINPUT_TESTE_CLIQUE: '6', NIWINPUT_ID: '9', NIWINPUT_CANO: nome },
    });
    await new Promise((ok) => p.once('exit', ok));
    srv.close();
    const txt = readFileSync(log, 'utf8');
    expect(pedidos[0]).toMatchObject({ liga: true, id: 9 });
    expect(txt).toContain('upscale: Preparando o upscale');
    // a janela do jogo de teste fica minimizada: a DLL percebe que o jogo não ficou do tamanho pedido e avisa
    expect(txt).toMatch(/upscale: (Este jogo não deixou|Ligado)/);
  }, 30_000);
});
