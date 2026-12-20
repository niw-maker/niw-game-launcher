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
});
