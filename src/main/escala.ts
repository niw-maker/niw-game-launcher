// Upscale com IA (Niw Escala). O menu dentro do jogo (Shift+F1) pede pelo cano do overlay; o launcher:
//   - vê se há placa NVIDIA RTX e se a IA de aumento dela (RTX Video Super Resolution) está ligada no driver;
//   - se estiver desligada, mostra uma janela explicando e, se a pessoa aceitar, liga com permissão de administrador;
//   - abre o niwescala.exe para o jogo e fecha quando o menu desliga. Modo: "ia" (IA da NVIDIA, RTX), "intel"
//     (super-resolução da Intel, Arc/Iris Xe) ou "rede" (rede neural própria, qualquer placa).
// O niwescala para sozinho quando a entrada dele fecha (launcher fechou ou caiu); se ele sair com erro, o
// launcher chama "niwescala --restaura", que devolve o cursor do Windows.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';

// classe dos adaptadores de vídeo no registro (cada placa é uma subchave 0000, 0001, ...)
export const CLASSE_VIDEO = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';
export const VALOR_VSR = '_User_Global_VAL_SuperResolution'; // 0 desligado, 1-4 qualidade, 5 automático

export interface Placa { chave: string; nome: string; vsr: number | null }

// lê a saída de "reg query <classe> /s" (só o que interessa: nome da placa e a opção da IA)
export function lePlacas(saida: string): Placa[] {
  const placas: Placa[] = [];
  let atual: Placa | null = null;
  for (const linha of saida.split(/\r?\n/)) {
    if (/^HKEY_/i.test(linha)) {
      atual = /\\\d{4}$/.test(linha.trim()) ? { chave: linha.trim(), nome: '', vsr: null } : null;
      if (atual) placas.push(atual);
      continue;
    }
    const m = linha.match(/^\s+(\S+)\s+(REG_\w+)\s+(.*)$/);
    if (!m || !atual) continue;
    if (m[1] === 'DriverDesc') atual.nome = m[3].trim();
    else if (m[1] === VALOR_VSR) atual.vsr = Number.parseInt(m[3], 16);
  }
  return placas.filter((p) => p.nome);
}

export const ehRtx = (p: Placa) => /nvidia/i.test(p.nome) && /\brtx\b/i.test(p.nome);
// Intel com super-resolução de vídeo de verdade (no UHD 630 testado aqui ela quase não muda a imagem)
export const ehIntelVsr = (p: Placa) => /intel/i.test(p.nome) && /\barc\b|iris\(r\) xe|iris xe/i.test(p.nome);

// só os dois valores (a chave inteira tem mais de 1 MB e leva ~30 s para listar)
function regQuery(valor: string): Promise<string> {
  return new Promise((ok) => {
    execFile('reg', ['query', CLASSE_VIDEO, '/s', '/v', valor], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (_e, out) => ok(String(out ?? '')));
  });
}
export async function placasDoPc(): Promise<Placa[]> {
  const [nomes, vsr] = await Promise.all([regQuery('DriverDesc'), regQuery(VALOR_VSR)]);
  // junta as duas listas pela chave da placa
  const porChave = new Map<string, number | null>();
  let chave = '';
  for (const l of vsr.split(/\r?\n/)) {
    if (/^HKEY_/i.test(l)) chave = l.trim();
    const m = l.match(/^\s+_User_Global_VAL_SuperResolution\s+REG_DWORD\s+(\S+)/);
    if (m && chave) porChave.set(chave, Number.parseInt(m[1], 16));
  }
  return lePlacas(nomes).map((p) => ({ ...p, vsr: porChave.get(p.chave) ?? null }));
}

// liga a IA nas placas indicadas, com permissão de administrador (o Windows mostra o pedido)
export function ligaVsrComoAdmin(chaves: string[]): Promise<boolean> {
  const cmds = chaves.map((k) => `reg add "${k}" /v ${VALOR_VSR} /t REG_DWORD /d 4 /f`).join(' & ');
  const ps = `try { $p = Start-Process cmd -ArgumentList '/c ${cmds.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode } catch { exit 1 }`;
  // comando em base64 (UTF-16): as aspas do caminho do registro chegam intactas ao PowerShell
  const cod = Buffer.from(ps, 'utf16le').toString('base64');
  return new Promise((ok) => {
    execFile('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', cod], { windowsHide: true }, (e) => ok(!e));
  });
}

export const TEXTO_PERGUNTA = {
  titulo: 'Ligar a IA de aumento da NVIDIA',
  corpo: [
    'Para o upscale usar a inteligência artificial da sua placa NVIDIA (RTX Video Super Resolution), o launcher precisa ligar essa opção no driver de vídeo.',
    'É a mesma opção "Super resolução" do Painel de controle da NVIDIA (Ajustar configurações de imagem de vídeo → Aprimoramento de vídeo RTX). O launcher só liga essa opção, na qualidade máxima, e ela vale para o PC todo.',
    'O Windows vai pedir permissão de administrador. Dá para desligar depois no próprio Painel da NVIDIA.',
  ],
  sim: 'Ligar (pede administrador)',
  nao: 'Agora não (usar a rede neural do launcher)',
};

export interface EscalaDeps {
  exe: string;
  logDir: string;
  placas?: () => Promise<Placa[]>;
  pergunta: () => Promise<boolean>;            // janela explicando; true = aceitou
  ligaVsr?: (chaves: string[]) => Promise<boolean>;
  extra?: string[];                            // testes: --saida fora da tela etc.
}

export class Escala {
  private procs = new Map<number, { p: ChildProcess; modo: string }>();
  private perguntando: Promise<string> | null = null;
  constructor(private d: EscalaDeps) {}

  ativos(): number[] { return [...this.procs.keys()]; }

  // decide o modo: "ia" (RTX com a IA ligada ou ligada agora), "intel" (Arc/Iris Xe) ou "rede" (as outras)
  private async modo(): Promise<string> {
    const placas = await (this.d.placas ?? placasDoPc)();
    const rtx = placas.filter(ehRtx);
    const semIa = placas.some(ehIntelVsr) ? 'intel' : 'rede';
    if (!rtx.length) return semIa;
    const desligadas = rtx.filter((p) => !p.vsr);
    if (!desligadas.length) return 'ia';
    if (!(await this.d.pergunta())) return 'rede';
    const ok = await (this.d.ligaVsr ?? ligaVsrComoAdmin)(desligadas.map((p) => p.chave));
    if (!ok) return 'rede';
    const depois = (await (this.d.placas ?? placasDoPc)()).filter(ehRtx);
    return depois.some((p) => p.vsr) ? 'ia' : 'rede';
  }

  async liga(idJogo: number, pid: number): Promise<string> {
    const ja = this.procs.get(pid);
    if (ja) return `ok ${ja.modo}`;
    // uma pergunta por vez (dois pedidos seguidos não abrem duas janelas)
    if (!this.perguntando) this.perguntando = this.modo().finally(() => { this.perguntando = null; });
    const modo = await this.perguntando;
    if (this.procs.has(pid)) return `ok ${this.procs.get(pid)!.modo}`;
    const log = join(this.d.logDir, `escala-${idJogo || pid}.log`);
    const p = spawn(this.d.exe, ['--pid', String(pid), '--modo', modo, '--log', log, ...(this.d.extra ?? [])], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    p.on('error', () => { if (this.procs.get(pid)?.p === p) this.procs.delete(pid); });
    p.on('exit', (code) => {
      if (this.procs.get(pid)?.p === p) this.procs.delete(pid);
      // saída com erro: devolve o cursor do Windows por garantia
      if (code !== 0) spawn(this.d.exe, ['--restaura'], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
    });
    this.procs.set(pid, { p, modo });
    return `ok ${modo}`;
  }

  desliga(pid: number): string {
    const a = this.procs.get(pid);
    if (a) { a.p.stdin?.end(); this.procs.delete(pid); }
    return 'ok';
  }

  paraTudo(): void { for (const pid of [...this.procs.keys()]) this.desliga(pid); }
}
