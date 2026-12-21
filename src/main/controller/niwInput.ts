// Niw Input: o "Steam Input" próprio do launcher. Abre o jogo com a DLL do Niw Input dentro (injeção na
// criação do processo; nenhum arquivo do jogo é alterado) e lê o que aconteceu no registro da sessão.
// Detalhes da DLL em native/niwinput/.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { NiwInputLeitura, NiwInputModo, NiwInputPadrao, NiwInputStatus, OverlayConfig, OverlayJogo, OverlayJogoEstado, OverlayLembrar, OverlayModo } from '@shared/types';
import type { Db, GameRow } from '../db';
import { readPe } from './pe';
import { appIdReal, mapaOficial } from './steamInputMapa';

/** Anti-cheats que podem acusar uma DLL de fora: nesses jogos o launcher não entra só para mostrar o FPS. */
export function temAntiCheat(pasta: string): boolean {
  const nomes = ['EasyAntiCheat', 'BattlEye', 'EasyAntiCheat_EOS_Setup.exe', 'EasyAntiCheat_Setup.exe', 'BEService.exe', 'vgk.sys', 'nProtect', 'XignCode', 'mhyprot2.sys'];
  const pastas = [pasta, dirname(pasta)];
  return pastas.some((p) => nomes.some((n) => existsSync(join(p, n))));
}

export interface ExeLaunch { file: string; args: string[]; env: NodeJS.ProcessEnv }

export class NiwInput {
  private teste: ChildProcessWithoutNullStreams | null = null;

  constructor(private db: Db, private resDir: string, private logDir: string) {}

  padrao(): NiwInputPadrao { return this.db.getSetting<NiwInputPadrao>('niwInputPadrao', 'repacks'); }
  setPadrao(v: NiwInputPadrao) { this.db.setSetting('niwInputPadrao', v); }

  /** Manter a camada da Steam (overlay/Steam Input) fora dos jogos. Desligado: os convites do online-fix usam o overlay. */
  semOverlay(): boolean { return this.db.getSetting<boolean>('niwInputSemOverlay', false); }
  setSemOverlay(v: boolean) { this.db.setSetting('niwInputSemOverlay', v); }

  overlay(): OverlayConfig { return { fps: false, pos: 0, ...this.db.getSetting<Partial<OverlayConfig>>('overlay', {}) }; }
  setOverlay(v: Partial<OverlayConfig>) { this.db.setSetting('overlay', { ...this.overlay(), ...v }); }

  // ---- overlay por jogo (contador, menu Shift+F1, upscale): modo próprio e "Abrir este jogo sempre assim"
  private overlaysJogos(): Record<string, OverlayJogo> { return this.db.getSetting<Record<string, OverlayJogo>>('overlayJogos', {}); }

  overlayJogo(id: number): OverlayJogo {
    const o = this.overlaysJogos()[id];
    return { modo: o?.modo ?? 'padrao', lembrar: o?.lembrar ?? null };
  }

  private gravaOverlayJogo(id: number, o: OverlayJogo) {
    const m = this.overlaysJogos();
    if (o.modo === 'padrao' && !o.lembrar) delete m[id]; else m[id] = o;
    this.db.setSetting('overlayJogos', m);
  }

  setOverlayModo(id: number, modo: OverlayModo) { this.gravaOverlayJogo(id, { ...this.overlayJogo(id), modo }); }

  /** Guarda (ou, com null, esquece) o que o jogo abre sozinho: contador, canto, upscale, geração de quadros e fator. */
  setLembrar(id: number, l: OverlayLembrar | null) { this.gravaOverlayJogo(id, { ...this.overlayJogo(id), lembrar: l }); }

  /** O launcher entra neste jogo com o overlay? 'desligado' nunca; 'ligado' sempre; padrão: contador global ligado (ou jogo com "sempre assim") e Niw Input não desligado. */
  overlayLigado(r: GameRow): boolean {
    const o = this.overlayJogo(Number(r.id));
    if (o.modo === 'desligado') return false;
    if (o.modo === 'ligado') return true;
    return (this.overlay().fps || o.lembrar != null) && this.modo(Number(r.id)) !== 'desligado';
  }

  /** Situação do overlay do jogo para a tela dele: ligado e, quando não entra (ou entra com ressalva), o porquê. */
  overlayEstado(r: GameRow): OverlayJogoEstado {
    const id = Number(r.id), cfg = this.overlayJogo(id);
    // com o controle ligado a DLL entra de qualquer jeito: o menu Shift+F1 vale, só o modo "desligado" tira o overlay
    const pelaDll = cfg.modo !== 'desligado' && this.ligado(r) && !this.overlayLigado(r);
    const ligado = this.overlayLigado(r) || pelaDll;
    let motivo: string | undefined;
    if (pelaDll) return { cfg, ligado, motivo: 'O contador começa escondido (Shift+F2 mostra); o menu Shift+F1 funciona porque o Niw Input está ligado.' };
    const exe = r.exe_path ? String(r.exe_path) : '';
    const pastas = [exe ? dirname(exe) : null, r.install_dir ? String(r.install_dir) : null].filter((x): x is string => !!x);
    if (cfg.modo === 'padrao' && !ligado) motivo = this.modo(id) === 'desligado' && (this.overlay().fps || cfg.lembrar) ? 'Segue o Niw Input, que está desligado neste jogo.' : 'O contador de FPS está desligado nas Configurações.';
    else if (ligado && !this.ligado(r) && pastas.some((p) => temAntiCheat(p))) motivo = 'Este jogo tem anti-cheat na pasta: o launcher não entra nele (jogo aberto sem o Niw Input).';
    return { cfg, ligado, motivo };
  }

  /** Variáveis do ambiente para as opções do jogo: contador (visível e canto) e, com "sempre assim", o upscale. */
  ambienteOverlay(r: GameRow): Record<string, string> {
    const ov = this.overlay(), l = this.overlayJogo(Number(r.id)).lembrar;
    const env: Record<string, string> = { NIWINPUT_FPS: (l?.fps ?? ov.fps) ? '1' : '0', NIWINPUT_FPS_POS: String(l?.pos ?? ov.pos) };
    if (l) { env.NIWINPUT_LEMBRAR = '1'; env.NIWINPUT_ESCALA = !l.escala ? '0' : l.quadros ? '2' : '1'; env.NIWINPUT_ESCALA_FATOR = String(l.fator); }
    return env;
  }

  /** Nome, número e minutos jogados antes desta sessão, para o menu do overlay (Shift+F1). */
  infoMenu(r: GameRow): { NIWINPUT_JOGO: string; NIWINPUT_ID: string; NIWINPUT_MINUTOS: string } {
    const seg = (this.db as any).getGame?.(Number(r.id))?.playtimeSeconds ?? 0;
    return { NIWINPUT_JOGO: String(r.name).replace(/[|\r\n]/g, ' '), NIWINPUT_ID: String(r.id), NIWINPUT_MINUTOS: String(Math.floor(seg / 60)) };
  }

  /** Escolha própria do jogo (null = segue o padrão). */
  modo(id: number): NiwInputModo | null { return this.modos()[id] ?? null; }

  private modos(): Record<string, NiwInputModo> { return this.db.getSetting<Record<string, NiwInputModo>>('niwInputJogos', {}); }

  setModo(id: number, modo: NiwInputModo | 'padrao') {
    const m = this.modos();
    if (modo === 'padrao') delete m[id]; else m[id] = modo;
    this.db.setSetting('niwInputJogos', m);
  }

  /** Ligado para este jogo? (escolha do jogo; senão o padrão: repacks = tudo que não é da Steam) */
  ligado(r: GameRow): boolean {
    const m = this.modos()[Number(r.id)];
    if (m) return m === 'ligado';
    const p = this.padrao();
    return p === 'todos' || (p === 'repacks' && r.source !== 'steam');
  }

  private logFile(id: number) { return join(this.logDir, `${id}.log`); }

  /** Como abrir o exe com o Niw Input (null = abrir normal). */
  async wrap(r: GameRow, exe: string, args: string[], cwd: string): Promise<ExeLaunch | null> {
    if (!/\.exe$/i.test(exe)) return null;
    // o controle (Niw Input ligado) ou só o overlay (contador, menu, upscale); "desligado" no jogo vale para os dois
    const controle = this.ligado(r);
    const soOverlay = !controle && this.overlayLigado(r) && !temAntiCheat(dirname(exe));
    // overlay desligado de propósito neste jogo (com o controle ligado a DLL entra, mas sem desenhar nada)
    const semOverlay = this.overlayJogo(Number(r.id)).modo === 'desligado';
    if (!controle && !soOverlay) return null;
    const pe = readPe(exe);
    if (!pe || (pe.arch !== 'x64' && pe.arch !== 'x86')) return null;
    const iniciar = join(this.resDir, pe.arch, 'niwinput-iniciar.exe');
    if (!existsSync(iniciar)) return null;
    mkdirSync(this.logDir, { recursive: true });
    const log = this.logFile(Number(r.id));
    rmSync(log, { force: true }); // um registro por sessão
    // jogos com o sistema de ações da Steam (ex.: BLEACH): o mapa oficial de controle, para o Niw Input responder no lugar dela
    let siapi = '';
    if (controle && pe.arch === 'x64') {
      const appId = appIdReal(exe, (r.steam_appid ?? r.metadata_appid ?? null) as number | null);
      if (appId) {
        const m = await mapaOficial(appId, join(this.logDir, '..', '..', 'niwinput', 'mapas')).catch(() => null);
        if (m?.arquivo) siapi = m.arquivo;
      }
    }
    const env: NodeJS.ProcessEnv = { ...process.env, NIWINPUT_LOG: log, NIWINPUT_SEM_OVERLAY: this.semOverlay() ? '1' : '0', NIWINPUT_SIAPI: siapi, ...this.infoMenu(r), NIWINPUT_CONTROLE: controle ? '1' : '0', ...this.ambienteOverlay(r) };
    if (semOverlay) env.NIWINPUT_OVERLAY = '0'; // a DLL não instala o overlay e a camada Vulkan nem entra (sem o VK_ADD_IMPLICIT_LAYER_PATH)
    else {
      // jogos Vulkan: a camada do overlay (niwvk.json) entra só neste jogo, pela variável; nada vai para o registro
      env.VK_ADD_IMPLICIT_LAYER_PATH = [join(this.resDir, pe.arch), process.env.VK_ADD_IMPLICIT_LAYER_PATH].filter(Boolean).join(';');
      delete env.NIWINPUT_OVERLAY;
    }
    return { file: iniciar, args: ['--dir', cwd, '--', exe, ...args], env };
  }

  status(r: GameRow): NiwInputStatus {
    const modo = this.modos()[Number(r.id)] ?? null;
    const exe = r.exe_path ? String(r.exe_path) : '';
    let disponivel = true; let motivo: string | undefined;
    if (r.source === 'steam' && !exe) { disponivel = false; motivo = 'Jogos abertos pela Steam são iniciados por ela; o Niw Input vale para os jogos que o launcher abre (repacks e adicionados).'; }
    else if (!/\.exe$/i.test(exe)) { disponivel = false; motivo = 'O Niw Input precisa de um .exe (este jogo abre por atalho ou .bat).'; }
    return { modo: modo ?? 'padrao', ligado: this.ligado(r), disponivel, motivo, ultima: this.ultima(Number(r.id)) };
  }

  /** Lê o registro da última sessão do jogo. */
  private ultima(id: number): NiwInputStatus['ultima'] {
    const f = this.logFile(id);
    if (!existsSync(f)) return null;
    const linhas = readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
    const tem = (re: RegExp) => linhas.some((l) => re.test(l));
    const controles = [...new Set(linhas.map((l) => l.match(/controle encontrado: (.+?) \(/)?.[1]).filter((x): x is string => !!x))];
    let consultas = 0, conectado = 0, botoes = false, xboxSistema = 0;
    for (const l of linhas) {
      const m = l.match(/consultou os controles (\d+) vezes \((\d+) com controle conectado\)/);
      if (m) { consultas = Math.max(consultas, Number(m[1])); conectado = Math.max(conectado, Number(m[2])); }
      if (/botões apertados até agora: sim/.test(l)) botoes = true;
      const x = l.match(/controles XInput do sistema: (\d+)/);
      if (x) xboxSistema = Math.max(xboxSistema, Number(x[1]));
    }
    return {
      quando: statSync(f).mtimeMs,
      injetado: tem(/entrou em/),
      xinput: tem(/pediu a XInput|carregado em/),
      nativo: tem(/suporte nativo/),
      escondido: tem(/original escondido/),
      wgi: tem(/Windows\.Gaming\.Input bloqueada/),
      overlay: tem(/camada da Steam/),
      siapiMapa: tem(/mapa do Steam Input carregado/),
      siapiUsado: tem(/sistema de ações da Steam: o Niw Input respondeu/),
      controles,
      consultas,
      conectado,
      botoes,
      xboxSistema,
      linhas: linhas.slice(-40),
    };
  }

  // ---- teste do controle ao vivo (Configurações → Controle)
  testeIniciar(onLeitura: (l: NiwInputLeitura) => void) {
    this.testeParar();
    const exe = join(this.resDir, 'niwinput-teste.exe');
    const dll = join(this.resDir, 'x64', 'niwinput.dll');
    if (!existsSync(exe) || !existsSync(dll)) throw new Error('Arquivos do Niw Input não encontrados');
    const p = spawn(exe, [dll, '0'], { windowsHide: true, env: { ...process.env, NIWINPUT_LOG: join(this.logDir, 'teste.log'), NIWINPUT_SEM_OVERLAY: '0' } });
    let resto = '';
    p.stdout.on('data', (d: Buffer) => {
      const partes = (resto + d.toString('utf8')).split('\n');
      resto = partes.pop() ?? '';
      const ultima = partes.filter((x) => x.startsWith('{')).pop();
      if (ultima) { try { onLeitura(JSON.parse(ultima)); } catch { /* linha incompleta */ } }
    });
    p.on('exit', () => { if (this.teste === p) this.teste = null; });
    this.teste = p;
  }

  testeVibrar() { this.teste?.stdin.write('v\n'); }

  testeParar() {
    if (!this.teste) return;
    try { this.teste.stdin.end(); } catch { /* já fechado */ }
    const p = this.teste;
    setTimeout(() => { if (!p.killed && p.exitCode === null) p.kill(); }, 1500);
    this.teste = null;
  }
}
