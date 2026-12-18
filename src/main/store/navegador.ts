// Janela de navegador do launcher para sites que só baixam pelo navegador (gofile, 1fichier, buzzheavier…).
// O usuário usa o site normalmente e clica em Download; o launcher assume o download (aba Downloads, pasta de
// repacks, descompactar e instalar no fim). Nada é contornado: é o próprio usuário navegando no site.
import { BrowserWindow, session, type WebContents } from 'electron';
import type { Downloader } from './downloader';

const PARTICAO = 'persist:baixar';
const contexto = new Map<number, { title: string; source: string; pagina: string }>();
let ligado = false;

export interface AvisosNavegador { toast: (m: string) => void; downloadsMudou: () => void }

function liga(downloader: Downloader, avisos: AvisosNavegador) {
  if (ligado) return;
  ligado = true;
  const s = session.fromPartition(PARTICAO);
  s.on('will-download', (_e, item, wc: WebContents | undefined) => {
    const ctx = (wc && contexto.get(wc.id)) ?? { title: item.getFilename(), source: 'navegador', pagina: item.getURL() };
    const id = downloader.adotar(ctx.title, ctx.source, ctx.pagina, item);
    if (id == null) avisos.toast(`Download bloqueado: "${item.getFilename()}" não parece arquivo de jogo (pode ser anúncio do site)`);
    else { avisos.toast(`Baixando "${item.getFilename()}": acompanhe na aba Downloads`); avisos.downloadsMudou(); }
  });
}

/** Abre o site numa janela do launcher; os downloads feitos nela entram na aba Downloads. */
export function abrirNavegador(url: string, title: string, source: string, downloader: Downloader, pai: BrowserWindow | null, avisos: AvisosNavegador) {
  liga(downloader, avisos);
  const w = new BrowserWindow({
    width: 1180, height: 820, parent: pai ?? undefined, autoHideMenuBar: true, backgroundColor: '#0f1218',
    title: `Baixar: ${title} (clique em Download no site)`,
    // sem preload e sem Node: a página do site não tem acesso nenhum ao launcher
    webPreferences: { partition: PARTICAO, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const wc = w.webContents;
  contexto.set(wc.id, { title, source, pagina: url });
  w.on('closed', () => contexto.delete(wc.id));
  // anúncios abrem janelas novas: bloqueia; link do próprio site abre na mesma janela
  wc.setWindowOpenHandler(({ url: novo }) => {
    try { if (new URL(novo).hostname.endsWith(new URL(wc.getURL() || url).hostname.split('.').slice(-2).join('.'))) void wc.loadURL(novo); } catch { /* ignora */ }
    return { action: 'deny' };
  });
  wc.on('page-title-updated', (e) => e.preventDefault()); // mantém o título com a instrução
  void w.loadURL(url);
  return w;
}
