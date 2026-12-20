import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { iniciaCanoOverlay } from '../src/main/overlayCano';

const RES = join(__dirname, '..', 'resources', 'niwinput');
const TMP = join(__dirname, 'tmp', 'menu');

// cano próprio dos testes: nunca o do launcher de verdade (que faria um backup de verdade)
const canoTeste = (n: string) => `\\\\.\\pipe\\niw-teste-${n}-${process.pid}`;

describe('menu do overlay (Shift+F1)', () => {
  it('o cano do launcher responde ao pedido de backup', async () => {
    const pedidos: number[] = [];
    const nome = canoTeste('unit');
    const srv = iniciaCanoOverlay(async (id) => { pedidos.push(id); return 'Backup feito!\nlinha extra'; }, nome);
    const resp = await new Promise<string>((ok, falha) => {
      const c = connect(nome, () => c.write('backup 42\n'));
      let r = '';
      c.on('data', (d) => { r += d.toString('utf8'); });
      c.on('end', () => ok(r));
      c.on('error', falha);
    });
    srv.close();
    expect(pedidos).toEqual([42]);
    expect(resp).toBe('Backup feito! linha extra\n');
  });

  it('o cano guarda o canto do contador escolhido no menu', async () => {
    const posicoes: number[] = [];
    const nome = canoTeste('pos');
    const srv = iniciaCanoOverlay(async () => '', nome, (p) => posicoes.push(p));
    const resp = await new Promise<string>((ok, falha) => {
      const c = connect(nome, () => c.write('pos 2\n'));
      let r = '';
      c.on('data', (d) => { r += d.toString('utf8'); });
      c.on('end', () => ok(r));
      c.on('error', falha);
    });
    srv.close();
    expect(posicoes).toEqual([2]);
    expect(resp).toBe('ok\n');
  });

  const teste = process.env.NIWGL_TESTE_OVERLAY;
  it.skipIf(!teste || !existsSync(teste))('dentro do jogo: o menu pede o backup ao launcher e mostra a resposta', async () => {
    rmSync(TMP, { recursive: true, force: true });
    mkdirSync(TMP, { recursive: true });
    const nome = canoTeste('real');
    const pedidos: number[] = [];
    const srv = iniciaCanoOverlay(async (id) => { pedidos.push(id); return 'Backup feito! (teste)'; }, nome);
    const log = join(TMP, 'log.txt');
    await new Promise<void>((ok) => {
      const p = spawn(join(RES, 'x64', 'niwinput-iniciar.exe'), ['--esperar', '--', teste!, '11', '4'], {
        env: { ...process.env, NIWINPUT_LOG: log, NIWINPUT_FPS: '1', NIWINPUT_CONTROLE: '0', NIWINPUT_MENU: '1', NIWINPUT_TESTE_BACKUP: '1', NIWINPUT_ID: '7', NIWINPUT_JOGO: 'Teste', NIWINPUT_CANO: nome, NIWINPUT_OVERLAY_FOTO: join(TMP, 'menu.bmp') },
      });
      p.once('exit', () => ok());
    });
    srv.close();
    expect(pedidos).toEqual([7]);
    const txt = readFileSync(log, 'utf8');
    expect(txt).toContain('backup pedido pelo menu: Backup feito! (teste)');
    expect(txt).toContain('desenhando no Direct3D 11');
  }, 30_000);

  // como na Steam: clique com o mouse num botão do menu e o jogo sem receber nada enquanto o menu está aberto
  // (o clique é simulado dentro do jogo de teste; o mouse de verdade não é mexido)
  for (const controle of ['0', '1']) {
    it.skipIf(!teste || !existsSync(teste))(`mouse no menu e entrada segura longe do jogo (controle=${controle})`, async () => {
      rmSync(TMP, { recursive: true, force: true });
      mkdirSync(TMP, { recursive: true });
      const nome = canoTeste(`mouse${controle}`);
      const posicoes: number[] = [];
      const srv = iniciaCanoOverlay(async () => '', nome, (p) => posicoes.push(p));
      const log = join(TMP, 'log.txt');
      const saida = await new Promise<string>((ok) => {
        const p = spawn(join(RES, 'x64', 'niwinput-iniciar.exe'), ['--esperar', '--', teste!, '11', '4'], {
          env: { ...process.env, NIWINPUT_LOG: log, NIWINPUT_FPS: '1', NIWINPUT_CONTROLE: controle, NIWINPUT_MENU: '1', NIWINPUT_TESTE_CLIQUE: '2', NIWGL_TESTE_ENTRADA: '1', NIWINPUT_ID: '7', NIWINPUT_JOGO: 'Teste', NIWINPUT_CANO: nome, NIWINPUT_OVERLAY_FOTO: join(TMP, 'mouse.bmp') },
        });
        let o = '';
        p.stdout.on('data', (d) => { o += d.toString(); });
        p.once('exit', () => ok(o));
      });
      // o pedido "pos" sai numa thread do jogo: dá um instante para chegar
      for (let i = 0; i < 20 && !posicoes.length; i++) await new Promise((r) => setTimeout(r, 100));
      srv.close();
      // botão 2 = canto superior direito (0 é a chave do FPS, 1..4 os cantos): o contador vai para lá e o launcher guarda
      expect(readFileSync(log, 'utf8')).toContain('contador de FPS no canto 1');
      expect(posicoes).toEqual([1]);
      // tudo o que o jogo usa para ler teclado, mouse e controle passa pelo Niw Input
      for (const f of ['GetAsyncKeyState', 'GetKeyState', 'GetKeyboardState', 'GetCursorPos', 'SetCursorPos', 'ClipCursor', 'SetCursor', 'PeekMessageW', 'GetRawInputData', 'GetRawInputBuffer', 'XInputGetState'])
        expect(saida).toContain(`importa ${f}=niwinput.dll`);
      expect(saida).toContain('procura GetAsyncKeyState=niwinput.dll');
      expect(saida).toContain('dinput GetDeviceState=niwinput.dll GetDeviceData=niwinput.dll');
      // apertar não chega ao jogo; soltar chega (nada fica preso); o cursor do jogo fica escondido
      expect(saida).toContain('mensagens aperta=0 solta=2');
      expect(saida).toContain('cursor escondido=1');
    }, 30_000);
  }
});
