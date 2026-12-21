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
  abre?: (exe: string, args: string[]) => ChildProcess; // testes: processo falso no lugar do niwescala.exe
  restaura?: () => Promise<void>;              // testes: no lugar do "niwescala --restaura"
}

export class Escala {
  private procs = new Map<number, { p: ChildProcess; modo: string; quadros: boolean; semRestaura: boolean; saiu: Promise<void> }>();
  private filas = new Map<number, Promise<unknown>>();   // fila de pedidos por pid
  private ger = new Map<number, number>();               // geração do último pedido por pid
  private saindo = new Map<number, Promise<void>>();     // processo que o desliga mandou fechar e ainda não saiu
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

  // Pedidos do mesmo jogo (pid) andam um de cada vez numa fila, e cada liga/desliga leva um número de geração:
  // quem ficou velho depois de um await (veio outro pedido depois) é descartado, então o último pedido vence.
  private fila(pid: number, f: () => Promise<string>): Promise<string> {
    const r = (this.filas.get(pid) ?? Promise.resolve()).then(f);
    const cauda = r.catch(() => undefined);
    this.filas.set(pid, cauda);
    void cauda.then(() => { if (this.filas.get(pid) === cauda) this.filas.delete(pid); });
    return r;
  }

  // roda "niwescala --restaura" (devolve o cursor do Windows) e espera terminar
  private restaura(): Promise<void> {
    if (this.d.restaura) return this.d.restaura();
    return new Promise((ok) => {
      const t = setTimeout(ok, 3000);
      const fim = () => { clearTimeout(t); ok(); };
      spawn(this.d.exe, ['--restaura'], { stdio: 'ignore', windowsHide: true }).on('exit', fim).on('error', fim);
    });
  }

  // quadros: geração de quadros (--quadros 2, dobra o FPS na tela). Trocar o valor com o upscale ligado reinicia o niwescala.
  liga(idJogo: number, pid: number, quadros = false): Promise<string> {
    const g = (this.ger.get(pid) ?? 0) + 1;
    this.ger.set(pid, g);
    return this.fila(pid, () => this.ligaNaFila(idJogo, pid, quadros, g));
  }

  private async ligaNaFila(idJogo: number, pid: number, quadros: boolean, g: number): Promise<string> {
    const velho = () => g !== this.ger.get(pid);
    const resp = () => `ok ${this.procs.get(pid)?.modo ?? 'rede'}`;
    if (velho()) return resp();
    // um desliga anterior ainda saindo: espera (o novo não pode apagar o sinal de parar antes de o antigo vê-lo)
    const saindo = this.saindo.get(pid);
    if (saindo) { await saindo; if (velho()) return resp(); }
    const ja = this.procs.get(pid);
    if (ja && ja.quadros === quadros) return `ok ${ja.modo}`;
    if (ja) {
      // valor diferente: fecha o antigo e ESPERA ele sair (o evento de parar é nomeado por pid: abrir o novo antes
      // faria o novo ver o evento já sinalizado pelo antigo e parar na hora); no máximo 5 s, depois mata.
      // Sem "--restaura" nessa saída: o processo novo cuida do cursor, e o --restaura rodando junto com ele o atrapalharia.
      ja.semRestaura = true;
      ja.p.stdin?.end();
      const limite = setTimeout(() => ja.p.kill(), 5000);
      await ja.saiu;
      clearTimeout(limite);
      if (this.procs.get(pid) === ja) this.procs.delete(pid);
      if (velho()) return resp();
    }
    // uma pergunta por vez (dois pedidos seguidos não abrem duas janelas)
    // (na troca de "quadros" o modo já escolhido é mantido: não pergunta de novo)
    let modo = ja?.modo;
    if (!modo) {
      if (!this.perguntando) this.perguntando = this.modo().finally(() => { this.perguntando = null; });
      modo = await this.perguntando;
      if (velho()) return resp();
    }
    const log = join(this.d.logDir, `escala-${idJogo || pid}.log`);
    const args = ['--pid', String(pid), '--modo', modo, '--log', log, ...(quadros ? ['--quadros', '2'] : []), ...(this.d.extra ?? [])];
    const p = this.d.abre ? this.d.abre(this.d.exe, args) : spawn(this.d.exe, args, { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
    const reg = { p, modo, quadros, semRestaura: false, saiu: undefined as unknown as Promise<void> };
    // "saiu" só resolve depois do --restaura (se houver), para o próximo processo não abrir junto com ele
    reg.saiu = new Promise<void>((ok) => {
      let feito = false;
      const fim = () => { if (feito) return; feito = true; if (this.procs.get(pid) === reg) this.procs.delete(pid); ok(); };
      p.on('error', fim);
      p.on('exit', (code) => {
        if (this.procs.get(pid) === reg) this.procs.delete(pid);
        // saída com erro: devolve o cursor do Windows por garantia
        if (code !== 0 && !reg.semRestaura) void this.restaura().then(fim, fim); else fim();
      });
    });
    this.procs.set(pid, reg);
    return `ok ${modo}`;
  }

  desliga(pid: number): string {
    this.ger.set(pid, (this.ger.get(pid) ?? 0) + 1); // invalida liga em andamento (desliga depois de liga vence)
    const a = this.procs.get(pid);
    if (a) {
      // desligado no meio de um reinício: não vem processo novo para cuidar do cursor, então a saída com erro volta a restaurar
      a.semRestaura = false;
      a.p.stdin?.end(); this.procs.delete(pid);
      // o próximo liga espera este processo sair de verdade
      const limite = setTimeout(() => a.p.kill(), 5000);
      const s = a.saiu.then(() => { clearTimeout(limite); if (this.saindo.get(pid) === s) this.saindo.delete(pid); });
      this.saindo.set(pid, s);
    }
    return 'ok';
  }

  paraTudo(): void { for (const pid of [...this.procs.keys()]) this.desliga(pid); }
}
