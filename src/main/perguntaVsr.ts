// Janela por cima de tudo (inclusive do jogo) explicando o que o launcher vai fazer para ligar a IA de aumento da
// NVIDIA, com os botões de aceitar (o Windows pede administrador em seguida) ou seguir sem a IA.
import { BrowserWindow } from 'electron';
import { TEXTO_PERGUNTA } from './escala';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function paginaPergunta(): string {
  const t = TEXTO_PERGUNTA;
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>${esc(t.titulo)}</title><style>
  :root { color-scheme: dark; }
  body { margin: 0; font: 15px/1.5 "Segoe UI", sans-serif; background: #12151c; color: #e8ebf0; user-select: none; }
  .caixa { padding: 26px 30px 24px; }
  .topo { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
  .marca { width: 6px; height: 28px; border-radius: 3px; background: #f573b5; }
  h1 { margin: 0; font-size: 20px; font-weight: 600; }
  p { margin: 0 0 12px; color: #b9c1cc; }
  .botoes { display: flex; gap: 12px; margin-top: 22px; }
  a { flex: 1; text-align: center; padding: 11px 14px; border-radius: 8px; text-decoration: none; font-weight: 600; }
  .sim { background: #f573b5; color: #16101a; }
  .sim:hover { background: #ff94c8; }
  .nao { background: #262b35; color: #e8ebf0; }
  .nao:hover { background: #313744; }
  </style></head><body><div class="caixa">
  <div class="topo"><div class="marca"></div><h1>${esc(t.titulo)}</h1></div>
  ${t.corpo.map((c) => `<p>${esc(c)}</p>`).join('')}
  <div class="botoes"><a class="sim" href="niw:aceitar">${esc(t.sim)}</a><a class="nao" href="niw:recusar">${esc(t.nao)}</a></div>
  </div></body></html>`;
}

export function perguntaVsr(): Promise<boolean> {
  return new Promise((ok) => {
    let respondeu = false;
    const w = new BrowserWindow({
      width: 600, height: 440, resizable: false, minimizable: false, maximizable: false, alwaysOnTop: true,
      title: TEXTO_PERGUNTA.titulo, backgroundColor: '#12151c', autoHideMenuBar: true, show: false,
      webPreferences: { javascript: false, sandbox: true },
    });
    w.setAlwaysOnTop(true, 'screen-saver'); // por cima do jogo
    const responde = (v: boolean) => { if (respondeu) return; respondeu = true; ok(v); if (!w.isDestroyed()) w.close(); };
    w.webContents.on('will-navigate', (e, url) => { e.preventDefault(); responde(url === 'niw:aceitar'); });
    w.on('closed', () => responde(false));
    w.once('ready-to-show', () => { w.show(); w.focus(); });
    void w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(paginaPergunta())}`);
  });
}
