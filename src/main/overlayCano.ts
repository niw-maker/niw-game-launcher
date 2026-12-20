// "Cano" (named pipe) do overlay: o menu dentro do jogo (Shift+F1) pede coisas ao launcher por aqui.
// Pedido em texto "backup <id>\n"; a resposta é uma linha em UTF-8 que o menu mostra.
import { createServer, type Server } from 'node:net';

export const CANO_OVERLAY = '\\\\.\\pipe\\niw-game-launcher';

export function iniciaCanoOverlay(fazBackup: (id: number) => Promise<string>, nome = CANO_OVERLAY): Server {
  const srv = createServer((s) => {
    let buf = '';
    s.on('error', () => undefined);
    s.on('data', async (d) => {
      buf += d.toString('utf8');
      const m = buf.match(/^backup (\d+)/);
      if (!m) { if (buf.includes('\n')) s.end('Pedido desconhecido\n'); return; }
      buf = '';
      let resp: string;
      try { resp = await fazBackup(Number(m[1])); } catch (e: any) { resp = `Erro no backup: ${e?.message ?? e}`; }
      s.end(`${resp.replace(/[\r\n]+/g, ' ')}\n`);
    });
  });
  srv.on('error', (e) => console.error('[overlay] cano', e.message)); // outro launcher aberto já atende
  srv.listen(nome);
  return srv;
}
