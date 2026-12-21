// "Cano" (named pipe) do overlay: o menu dentro do jogo (Shift+F1) pede coisas ao launcher por aqui.
// Pedidos em texto, uma linha: "backup <id>" (backup do save) e "pos <0-3>" (canto do contador de FPS
// escolhido no menu, guardado para os próximos jogos). A resposta é uma linha em UTF-8 que o menu mostra.
import { createServer, type Server } from 'node:net';

export const CANO_OVERLAY = '\\\\.\\pipe\\niw-game-launcher';

// "escala liga <id do jogo> <pid> [quadros 0|1]" / "escala desliga <pid>": upscale com IA (Niw Escala); sem o 3º número = 0
export type PedidoEscala = { liga: true; id: number; pid: number; quadros: boolean } | { liga: false; pid: number };

export function iniciaCanoOverlay(fazBackup: (id: number) => Promise<string>, nome = CANO_OVERLAY, mudaPos?: (pos: number) => void, escala?: (p: PedidoEscala) => Promise<string>): Server {
  const srv = createServer((s) => {
    let buf = '';
    s.on('error', () => undefined);
    s.on('data', async (d) => {
      buf += d.toString('utf8');
      if (!buf.includes('\n')) return;
      const linha = buf.slice(0, buf.indexOf('\n')).trim();
      buf = '';
      let resp: string;
      const b = linha.match(/^backup (\d+)$/), p = linha.match(/^pos ([0-3])$/);
      const el = linha.match(/^escala liga (\d+) (\d+)(?: ([01]))?$/), ed = linha.match(/^escala desliga (\d+)$/);
      if (el || ed) {
        const ped: PedidoEscala = el ? { liga: true, id: Number(el[1]), pid: Number(el[2]), quadros: el[3] === '1' } : { liga: false, pid: Number(ed![1]) };
        try { resp = escala ? await escala(ped) : 'O launcher não tem o upscale'; } catch (e: any) { resp = `Erro no upscale: ${e?.message ?? e}`; }
      } else if (b) {
        try { resp = await fazBackup(Number(b[1])); } catch (e: any) { resp = `Erro no backup: ${e?.message ?? e}`; }
      } else if (p) {
        mudaPos?.(Number(p[1]));
        resp = 'ok';
      } else resp = 'Pedido desconhecido';
      s.end(`${resp.replace(/[\r\n]+/g, ' ')}\n`);
    });
  });
  srv.on('error', (e) => console.error('[overlay] cano', e.message)); // outro launcher aberto já atende
  srv.listen(nome);
  return srv;
}
