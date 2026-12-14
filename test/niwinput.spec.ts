import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPe } from '../src/main/controller/pe';
import { NiwInput } from '../src/main/controller/niwInput';

const RES = join(__dirname, '..', 'resources', 'niwinput');
const TMP = join(__dirname, 'tmp', 'niwinput');

function fakeDb() {
  const s = new Map<string, unknown>();
  return { getSetting: <T>(k: string, d: T) => (s.has(k) ? (s.get(k) as T) : d), setSetting: (k: string, v: unknown) => { s.set(k, v); } } as any;
}

describe('Niw Input', () => {
  it('leitor de executáveis: arquitetura e importações', () => {
    const x64 = readPe(join(RES, 'x64', 'niwinput.dll'))!;
    const x86 = readPe(join(RES, 'x86', 'niwinput.dll'))!;
    expect(x64.arch).toBe('x64');
    expect(x86.arch).toBe('x86');
    expect(x64.imports).toContain('hid.dll');
    expect(readPe(join(RES, 'x86', 'niwinput-iniciar.exe'))!.arch).toBe('x86');
    expect(readPe(join(__dirname, 'niwinput.spec.ts'))).toBeNull();
  });

  it('padrão: ligado nos repacks; escolha por jogo vale mais', () => {
    const n = new NiwInput(fakeDb(), RES, TMP);
    const repack = { id: 1, source: 'pasta', exe_path: 'C:\\x.exe' } as any;
    const steam = { id: 2, source: 'steam', exe_path: null } as any;
    expect(n.ligado(repack)).toBe(true);
    expect(n.ligado(steam)).toBe(false);
    n.setModo(1, 'desligado');
    expect(n.ligado(repack)).toBe(false);
    n.setModo(1, 'padrao');
    n.setPadrao('nenhum');
    expect(n.ligado(repack)).toBe(false);
    expect(n.status(steam).disponivel).toBe(false);
  });

  it('lê o registro da sessão', () => {
    rmSync(TMP, { recursive: true, force: true });
    mkdirSync(TMP, { recursive: true });
    writeFileSync(join(TMP, '7.log'), [
      '2026-12-13 12:43:53 [1] Niw Input 1.0.0 entrou em BoplBattle.exe (64 bits, modo injetado; esconder PS=1, bloquear WGI=1)',
      '2026-12-13 12:43:53 [1] Windows.Gaming.Input bloqueada para o jogo usar a XInput (Windows.Gaming.Input.Gamepad)',
      '2026-12-13 12:43:53 [1] o jogo pediu a XInput: recebeu a do Niw Input',
      '2026-12-13 12:43:53 [1] controle encontrado: DualSense por USB (relatório de 64 bytes)',
      '2026-12-13 12:43:53 [1] controle PlayStation original escondido do jogo (o jogo vê o do Niw Input)',
      '2026-12-13 12:43:57 [1] camada da Steam (overlay/Steam Input) mantida fora do jogo',
      '2026-12-13 12:44:01 [1] resumo: o jogo consultou os controles 499 vezes (490 com controle conectado); botões apertados até agora: sim',
    ].join('\r\n'));
    const u = new NiwInput(fakeDb(), RES, TMP).status({ id: 7, source: 'pasta', exe_path: 'C:\\a.exe' } as any).ultima!;
    expect(u).toMatchObject({ injetado: true, xinput: true, nativo: false, escondido: true, wgi: true, overlay: true, consultas: 499, conectado: 490, botoes: true });
    expect(u.controles).toEqual(['DualSense por USB']);
  });

  // injeção de verdade num programa do Windows, em 64 e 32 bits (não precisa de controle)
  for (const [arq, exe] of [['x64', 'C:\\Windows\\System32\\whoami.exe'], ['x86', 'C:\\Windows\\SysWOW64\\whoami.exe']] as const) {
    it.skipIf(!existsSync(exe))(`injeção ao abrir um processo (${arq})`, () => {
      mkdirSync(TMP, { recursive: true });
      const log = join(TMP, `inj-${arq}.log`);
      rmSync(log, { force: true });
      const out = execFileSync(join(RES, arq, 'niwinput-iniciar.exe'), ['--esperar', '--', exe], { env: { ...process.env, NIWINPUT_LOG: log }, encoding: 'utf8' });
      expect(out).toMatch(/pid=\d+/);
      expect(out).toMatch(/injetado=1/);
      const txt = readFileSync(log, 'utf8');
      expect(txt).toContain('entrou em whoami.exe');
      expect(txt).toContain(arq === 'x64' ? '64 bits, modo injetado' : '32 bits, modo injetado');
    }, 30_000);
  }

  it('arquitetura errada é recusada com mensagem clara', () => {
    let out = '';
    try { execFileSync(join(RES, 'x64', 'niwinput-iniciar.exe'), ['--', 'C:\\Windows\\SysWOW64\\whoami.exe'], { encoding: 'utf8' }); } catch (e: any) { out = String(e.stdout); }
    expect(out).toMatch(/erro=arquitetura diferente/);
  });

  // com o controle conectado de verdade (NIWGL_CONTROLE=1)
  it.skipIf(!process.env.NIWGL_CONTROLE)('lê o controle PlayStation conectado', () => {
    const out = execFileSync(join(RES, 'niwinput-teste.exe'), [join(RES, 'x64', 'niwinput.dll'), '2'], { env: { ...process.env, NIWINPUT_LOG: join(TMP, 'teste.log') }, encoding: 'utf8' });
    const ultima = JSON.parse(out.trim().split('\n').pop()!);
    expect(ultima.ps).toBeGreaterThanOrEqual(1);
    expect(ultima.posicoes.filter(Boolean).length).toBeGreaterThanOrEqual(1);
  }, 30_000);
});

describe('mapa oficial do Steam Input', async () => {
  const { appIdReal, mapaOficial } = await import('../src/main/controller/steamInputMapa');
  it('acha o ID real: online-fix, steam_appid.txt, Goldberg e biblioteca', () => {
    const base = join(TMP, 'ids');
    rmSync(base, { recursive: true, force: true });
    mkdirSync(join(base, 'of', 'Binaries', 'Win64'), { recursive: true });
    writeFileSync(join(base, 'of', 'OnlineFix.ini'), '[Main]\nRealAppId=1689620\nFakeAppId=480\n');
    expect(appIdReal(join(base, 'of', 'Binaries', 'Win64', 'Jogo.exe'), null)).toBe(1689620);
    mkdirSync(join(base, 'gb'), { recursive: true });
    writeFileSync(join(base, 'gb', 'steam_appid.txt'), '880940\n');
    expect(appIdReal(join(base, 'gb', 'Jogo.exe'), null)).toBe(880940);
    mkdirSync(join(base, 'cc'), { recursive: true });
    writeFileSync(join(base, 'cc', 'ColdClientLoader.ini'), '[SteamClient]\nAppId=5165390\n');
    expect(appIdReal(join(base, 'cc', 'HOOD.exe'), null)).toBe(5165390);
    mkdirSync(join(base, 'nada'), { recursive: true });
    expect(appIdReal(join(base, 'nada', 'x.exe'), 123)).toBe(123);
    expect(appIdReal(join(base, 'nada', 'x.exe'), 480)).toBeNull();
  });

  it.skipIf(!process.env.NIWGL_REDE)('baixa o mapa oficial do BLEACH (rede real)', async () => {
    const m = await mapaOficial(1689620, join(TMP, 'mapas'));
    expect(m.tipo).toBe('controller_ps5');
    expect(readFileSync(m.arquivo!, 'utf8')).toContain('_PAD_A_');
    const sem = await mapaOficial(1686940, join(TMP, 'mapas')); // Bopl Battle: não usa o sistema de ações
    expect(sem.arquivo).toBeNull();
  }, 60_000);
});
