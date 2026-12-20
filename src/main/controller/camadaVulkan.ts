// Camada Vulkan do overlay para jogos que o launcher não abre (Steam, atalho): a camada precisa estar
// registrada ANTES de o jogo abrir, então o launcher a registra no Windows do usuário (HKCU, como o
// RivaTuner, o OBS e a Steam fazem com as delas). Ela só liga nos jogos da lista jogos.txt (biblioteca,
// sem VAC, sem anti-cheat, sem "desligado"); em qualquer outro programa só repassa as chamadas.
// Com o contador desligado o registro é apagado.
import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from '../db';
import { isTooBroad } from '../watcher/matcher';
import type { AnexadorOverlay } from './anexar';
import type { NiwInput } from './niwInput';

const CHAVE = 'HKCU\\Software\\Khronos\\Vulkan\\ImplicitLayers';

export interface Registro { poe(valor: string): Promise<void>; tira(valor: string): Promise<void> }

const reg = (args: string[]) => new Promise<void>((ok) => execFile('reg.exe', args, { windowsHide: true }, () => ok()));
export const registroWindows: Registro = {
  poe: (v) => reg(['add', CHAVE, '/v', v, '/t', 'REG_DWORD', '/d', '0', '/f']),
  tira: (v) => reg(['delete', CHAVE, '/v', v, '/f']),
};

export function manifesto(arq: 'x64' | 'x86'): string {
  return JSON.stringify({
    file_format_version: '1.2.1',
    layer: {
      name: 'VK_LAYER_NIW_overlay', type: 'GLOBAL', library_path: '.\\niwvk.dll', library_arch: arq === 'x64' ? '64' : '32',
      api_version: '1.3.0', implementation_version: '1', description: 'Niw Game Launcher: contador de FPS dentro do jogo',
      disable_environment: { NIWINPUT_VK_DESLIGAR: '1' },
    },
  }, null, 2);
}

export class CamadaVulkan {
  private rodando = false;

  constructor(private db: Db, private niw: NiwInput, private anexador: AnexadorOverlay, private resDir: string, private logDir: string,
    private destino = join(process.env.LOCALAPPDATA ?? '', 'NiwGameLauncher', 'vulkan'), private registro: Registro = registroWindows) {}

  private manifestos() { return (['x64', 'x86'] as const).map((a) => join(this.destino, a, 'niwvk.json')); }

  /** Registra (ou tira) a camada e reescreve a lista de jogos permitidos. */
  async atualizar(): Promise<void> {
    if (this.rodando) return;
    this.rodando = true;
    try { await this.passo(); } finally { this.rodando = false; }
  }

  private async passo() {
    const ov = this.niw.overlay();
    if (!ov.fps) { for (const m of this.manifestos()) await this.registro.tira(m); return; }
    // cópia numa pasta fixa: a versão portátil do launcher roda de uma pasta temporária que muda
    for (const arq of ['x64', 'x86'] as const) {
      const de = join(this.resDir, arq, 'niwvk.dll'), dir = join(this.destino, arq), para = join(dir, 'niwvk.dll');
      if (!existsSync(de)) continue;
      mkdirSync(dir, { recursive: true });
      const igual = existsSync(para) && statSync(para).size === statSync(de).size && statSync(para).mtimeMs >= statSync(de).mtimeMs;
      if (!igual) { try { copyFileSync(de, para); } catch { /* em uso por um jogo aberto: fica a anterior */ } }
      writeFileSync(join(dir, 'niwvk.json'), manifesto(arq));
    }
    const linhas = ['fps=1', `pos=${ov.pos}`, `log=${this.logDir}`];
    for (const r of this.db.rawGames()) {
      const pasta = r.install_dir ? String(r.install_dir) : null;
      if (!pasta || r.missing || isTooBroad(pasta) || !existsSync(pasta)) continue;
      const porque = await this.anexador.motivo(r, join(pasta, 'jogo.exe'));
      if (!porque) { const i = this.niw.infoMenu(r); linhas.push(`jogo=${r.id}|${pasta}|${i.NIWINPUT_MINUTOS}|${i.NIWINPUT_JOGO}`); }
    }
    mkdirSync(this.logDir, { recursive: true });
    writeFileSync(join(this.destino, 'jogos.txt'), linhas.join('\r\n') + '\r\n', 'utf8');
    for (const m of this.manifestos()) if (existsSync(m)) await this.registro.poe(m);
  }
}
