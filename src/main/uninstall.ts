// Desinstalação sem restos: acha tudo o que o jogo deixou no PC (pasta, saves, dados em AppData/Documentos,
// pastas dos emuladores de Steam, registro do Windows e atalhos), mostra a lista e apaga o que o usuário marcar.
// Nada é apagado fora de pastas conhecidas de jogos/dados; pastas de sistema e pastas de repacks inteiras ficam de fora.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { lstat, readdir, rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { cleanGameName, normalizeName } from './library/names';
import type { RestoItem, RestoTipo } from '@shared/types';

const run = promisify(execFile);

export interface Ambiente {
  home: string; appData: string; localAppData: string; localLow: string; documents: string; savedGames: string;
  publicDir: string; programData: string; desktop: string; startMenu: string; startMenuComum: string; desktopComum: string;
}

export function ambientePadrao(documents?: string): Ambiente {
  const home = homedir();
  const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const programData = process.env.PROGRAMDATA ?? 'C:\\ProgramData';
  const publicDir = process.env.PUBLIC ?? 'C:\\Users\\Public';
  return {
    home, appData, programData, publicDir,
    localAppData: process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'),
    localLow: join(home, 'AppData', 'LocalLow'),
    documents: documents ?? join(home, 'Documents'),
    savedGames: join(home, 'Saved Games'),
    desktop: join(home, 'Desktop'),
    desktopComum: join(publicDir, 'Desktop'),
    startMenu: join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    startMenuComum: join(programData, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
  };
}

/** O que o launcher sabe do jogo para procurar os restos. */
export interface JogoParaDesinstalar {
  nome: string;
  fonte: string;
  pasta: string | null;
  exe: string | null;
  steamAppId: number | null;
  /** pastas e chaves de save que o motor de saves achou */
  saves: string[];
  savesRegistro: string[];
}

export interface Contexto {
  amb: Ambiente;
  /** pastas que nunca podem ser apagadas inteiras (pastas vigiadas, bibliotecas da Steam, dados do launcher) */
  protegidas: string[];
  /** pastas de outros jogos da biblioteca (não apagar nada que contenha uma delas) */
  outrosJogos: string[];
  /** lê o destino de um atalho .lnk (no Electron: shell.readShortcutLink) */
  alvoAtalho: (lnk: string) => string | null;
  /** entradas de desinstalação do Windows (Painel de Controle) */
  entradasDesinstalacao: () => Promise<EntradaDesinstalacao[]>;
  /** a chave existe no registro? */
  chaveExiste: (chave: string) => Promise<boolean>;
}

export interface EntradaDesinstalacao { chave: string; nome: string; local: string; desinstalador: string; icone: string }

const norm = (p: string) => p.toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '');
const dentro = (p: string, pasta: string) => { const a = norm(p), b = norm(pasta); return a === b || a.startsWith(b + '\\'); };

/** Nomes que sozinhos não identificam um jogo (evita apagar a pasta errada). */
const GENERICOS = new Set(['game', 'games', 'unity', 'unreal', 'unrealengine', 'engine', 'steam', 'launcher', 'nvidia', 'microsoft',
  'windows', 'temp', 'cache', 'data', 'saved', 'saves', 'config', 'common', 'mygames', 'bin', 'binaries', 'win64', 'content',
  'onlinefix', 'goldberg', 'codex', 'empress', 'crashreportclient', 'd3dscache', 'programs', 'packages', 'google', 'mozilla']);

export function chaveNome(s: string): string { return normalizeName(s).replace(/ /g, ''); }

/** Nomes que o jogo usa para as pastas de dados: o nome, a pasta, o exe, o projeto Unreal e o produto Unity. */
export function nomesDoJogo(j: JogoParaDesinstalar): { nomes: Set<string>; unity: { empresa: string; produto: string } | null } {
  const brutos = [j.nome, cleanGameName(j.nome)];
  if (j.pasta) brutos.push(cleanGameName(basename(j.pasta)));
  if (j.exe) brutos.push(basename(j.exe).replace(/\.exe$/i, '').replace(/-(Win64|Win32|WinGDK)(-Shipping)?$/i, '').replace(/[-_](x64|x86|dx11|dx12|vulkan)$/i, ''));
  let unity: { empresa: string; produto: string } | null = null;
  if (j.pasta && existsSync(j.pasta)) {
    let ents: string[] = [];
    try { ents = readdirSync(j.pasta); } catch { /* sem acesso */ }
    for (const e of ents) {
      // Unreal: <pasta>\<Projeto>\Binaries\Win64 → saves em LocalAppData\<Projeto>
      if (existsSync(join(j.pasta, e, 'Binaries', 'Win64')) && !/^engine$/i.test(e)) brutos.push(e);
      // Unity: <Jogo>_Data\app.info = empresa e produto → LocalLow\<empresa>\<produto> e HKCU\Software\<empresa>\<produto>
      if (/_Data$/i.test(e)) {
        try {
          const [empresa, produto] = readFileSync(join(j.pasta, e, 'app.info'), 'utf8').split(/\r?\n/).map((x) => x.trim());
          if (empresa && produto) { unity = { empresa, produto }; brutos.push(produto); }
        } catch { /* sem app.info */ }
      }
    }
  }
  const nomes = new Set(brutos.map(chaveNome).filter((n) => n.length >= 4 && !GENERICOS.has(n)));
  return { nomes, unity };
}

async function tamanho(p: string, limite = Date.now() + 15_000): Promise<number> {
  let s;
  try { s = await lstat(p); } catch { return 0; }
  if (!s.isDirectory() || s.isSymbolicLink()) return s.size;
  let total = 0;
  let ents: string[] = [];
  try { ents = await readdir(p); } catch { return 0; }
  for (const e of ents) { if (Date.now() > limite) break; total += await tamanho(join(p, e), limite); }
  return total;
}

/** Pode apagar esta pasta/arquivo? Nunca pastas de sistema, raízes de disco, pastas protegidas ou que contenham outro jogo. */
export function podeApagar(p: string, ctx: Contexto): boolean {
  const n = norm(p);
  if (!/^[a-z]:\\/.test(n) || n.split('\\').filter(Boolean).length < 3) return false;
  const a = ctx.amb;
  const largas = [a.home, a.appData, a.localAppData, a.localLow, a.documents, join(a.documents, 'My Games'), a.savedGames, a.publicDir,
    join(a.publicDir, 'Documents'), a.programData, a.desktop, a.desktopComum, a.startMenu, a.startMenuComum,
    'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', join(a.home, 'Downloads'), join(a.home, 'AppData')];
  if (largas.some((l) => norm(l) === n)) return false;
  if (/\\windows(\\|$)|\\system32(\\|$)/.test(n)) return false;
  // não apaga uma pasta protegida nem nada que contenha uma (a pasta de repacks, a Steam, os dados do launcher)
  if (ctx.protegidas.some((x) => dentro(x, n))) return false;
  if (ctx.outrosJogos.some((x) => dentro(x, n))) return false;
  return true;
}

/** Procura os restos do jogo. Não apaga nada. */
export async function procurarRestos(j: JogoParaDesinstalar, ctx: Contexto): Promise<RestoItem[]> {
  const itens: RestoItem[] = [];
  const vistos = new Set<string>();
  const add = async (tipo: RestoTipo, caminho: string, rotulo: string, opts: { admin?: boolean; marcado?: boolean; registro?: boolean } = {}) => {
    const k = norm(caminho);
    if (vistos.has(k)) return;
    if (!opts.registro && !podeApagar(caminho, ctx)) return;
    if (!opts.registro && j.pasta && tipo !== 'pasta-jogo' && dentro(caminho, j.pasta)) return; // já sai com a pasta do jogo
    vistos.add(k);
    itens.push({ id: `${tipo}:${k}`, tipo, caminho, rotulo, bytes: opts.registro ? 0 : await tamanho(caminho), admin: !!opts.admin, marcado: opts.marcado ?? true });
  };
  const a = ctx.amb;

  // 1. a pasta do jogo (jogos da Steam são desinstalados pela própria Steam)
  if (j.fonte === 'steam' && j.steamAppId) {
    itens.push({ id: `steam:${j.steamAppId}`, tipo: 'steam', caminho: `steam://uninstall/${j.steamAppId}`, rotulo: 'Desinstalar pela Steam (ela confirma e apaga a pasta do jogo)', bytes: j.pasta && existsSync(j.pasta) ? await tamanho(j.pasta) : 0, admin: false, marcado: true });
    if (j.pasta) vistos.add(norm(j.pasta));
  } else if (j.pasta && existsSync(j.pasta)) {
    await add('pasta-jogo', j.pasta, 'Pasta do jogo', { admin: dentro(j.pasta, 'C:\\Program Files') || dentro(j.pasta, 'C:\\Program Files (x86)') });
  }

  // 2. saves (os que o motor de saves conhece: manifesto do Ludusavi, emuladores de Steam, caminhos manuais)
  for (const s of j.saves) if (existsSync(s)) await add('save', s, 'Save do jogo');
  for (const k of j.savesRegistro) if (/^HKCU\\/i.test(k) && await ctx.chaveExiste(k)) await add('registro', k, 'Save no registro do Windows', { registro: true });

  // 3. pastas de dados com o nome do jogo (configurações, logs, caches, saves que o manifesto não conhece)
  const { nomes, unity } = nomesDoJogo(j);
  const raizes = [a.appData, a.localAppData, a.documents, join(a.documents, 'My Games'), a.savedGames, join(a.publicDir, 'Documents')];
  for (const r of raizes) {
    let ents: string[] = [];
    try { ents = readdirSync(r, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { continue; }
    for (const e of ents) if (nomes.has(chaveNome(e))) await add('dados', join(r, e), 'Dados e configurações');
  }
  // LocalLow\<empresa>\<produto> (Unity) e qualquer LocalLow\*\<nome>
  try {
    for (const emp of readdirSync(a.localLow, { withFileTypes: true }).filter((e) => e.isDirectory())) {
      if (nomes.has(chaveNome(emp.name))) { await add('dados', join(a.localLow, emp.name), 'Dados e configurações'); continue; }
      let prods: string[] = [];
      try { prods = readdirSync(join(a.localLow, emp.name)); } catch { continue; }
      for (const p of prods) {
        const exato = unity && chaveNome(emp.name) === chaveNome(unity.empresa) && chaveNome(p) === chaveNome(unity.produto);
        if (exato || nomes.has(chaveNome(p))) await add('dados', join(a.localLow, emp.name, p), 'Dados e configurações');
      }
    }
  } catch { /* sem LocalLow */ }
  if (unity) {
    const k = `HKCU\\Software\\${unity.empresa}\\${unity.produto}`;
    if (await ctx.chaveExiste(k)) await add('registro', k, 'Configurações no registro do Windows (Unity)', { registro: true });
  }

  // 4. entradas de "Programas instalados" que apontam para a pasta do jogo
  if (j.pasta) {
    for (const e of await ctx.entradasDesinstalacao().catch(() => [])) {
      const aponta = [e.local, e.desinstalador, e.icone].some((x) => x && dentro(x.replace(/^"|".*$/g, '').replace(/,\d+$/, ''), j.pasta!));
      if (aponta) await add('registro', e.chave, `Entrada em "Programas instalados" (${e.nome || 'sem nome'})`, { registro: true, admin: /^HKLM\\/i.test(e.chave) });
    }
  }

  // 5. atalhos que abrem o jogo
  if (j.pasta) {
    const pastas = [a.desktop, a.desktopComum, a.startMenu, a.startMenuComum];
    for (const base of pastas) {
      for (const lnk of listaAtalhos(base)) {
        const alvo = ctx.alvoAtalho(lnk);
        if (alvo && dentro(alvo, j.pasta)) {
          const admin = dentro(lnk, a.startMenuComum) || dentro(lnk, a.desktopComum);
          vistos.add(norm(lnk));
          itens.push({ id: `atalho:${norm(lnk)}`, tipo: 'atalho', caminho: lnk, rotulo: 'Atalho', bytes: 0, admin, marcado: true });
        }
      }
    }
  }
  return itens;
}

function listaAtalhos(base: string, prof = 0): string[] {
  let ents;
  try { ents = readdirSync(base, { withFileTypes: true }); } catch { return []; }
  const out: string[] = [];
  for (const e of ents) {
    const p = join(base, e.name);
    if (e.isDirectory() && prof < 3) out.push(...listaAtalhos(p, prof + 1));
    else if (/\.(lnk|url)$/i.test(e.name)) out.push(p);
  }
  return out;
}

/** Entradas de desinstalação do Windows (usuário e máquina, 64 e 32 bits). */
export async function lerEntradasDesinstalacao(): Promise<EntradaDesinstalacao[]> {
  const script = `$ErrorActionPreference='SilentlyContinue'; [Console]::OutputEncoding=[Text.Encoding]::UTF8
$r = foreach ($b in 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall') {
  Get-ChildItem $b | ForEach-Object { $p = Get-ItemProperty $_.PSPath; [pscustomobject]@{ chave = $_.Name; nome = [string]$p.DisplayName; local = [string]$p.InstallLocation; desinstalador = [string]$p.UninstallString; icone = [string]$p.DisplayIcon } } }
@($r) | ConvertTo-Json -Compress`;
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 60_000, maxBuffer: 32 * 1024 * 1024 });
  const j = JSON.parse(stdout.trim() || '[]');
  return (Array.isArray(j) ? j : [j]).map((e: any) => ({ ...e, chave: String(e.chave).replace(/^HKEY_LOCAL_MACHINE/i, 'HKLM').replace(/^HKEY_CURRENT_USER/i, 'HKCU') }));
}

export async function chaveExiste(chave: string): Promise<boolean> {
  try { await run('reg', ['query', chave], { windowsHide: true, timeout: 15_000 }); return true; } catch { return false; }
}

export interface ResultadoRemocao { apagados: number; liberados: number; falhas: string[] }

/** Apaga os itens escolhidos. Os que precisam de administrador vão juntos num só pedido de permissão do Windows. */
export async function apagarRestos(itens: RestoItem[], ctx: Contexto, abrirSteam: (url: string) => void): Promise<ResultadoRemocao> {
  const res: ResultadoRemocao = { apagados: 0, liberados: 0, falhas: [] };
  const admin: RestoItem[] = [];
  const pais = new Set<string>();
  for (const it of itens) {
    if (it.tipo === 'steam') { abrirSteam(it.caminho); res.apagados++; continue; }
    if (it.tipo !== 'registro' && !podeApagar(it.caminho, ctx)) { res.falhas.push(`${it.caminho}: protegido, não apaguei`); continue; }
    if (it.admin) { admin.push(it); continue; }
    try {
      if (it.tipo === 'registro') await run('reg', ['delete', it.caminho, '/f'], { windowsHide: true, timeout: 15_000 });
      else await rm(it.caminho, { recursive: true, force: true, maxRetries: 3 });
      res.apagados++; res.liberados += it.bytes;
      if (it.tipo !== 'registro') pais.add(dirname(it.caminho));
    } catch (e: any) { res.falhas.push(`${it.caminho}: ${e?.code ?? e?.message ?? e}`); }
  }
  if (admin.length) {
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
    const cmds = admin.map((it) => it.tipo === 'registro'
      ? `Remove-Item -LiteralPath ${q('Registry::' + it.caminho.replace(/^HKLM\\/i, 'HKEY_LOCAL_MACHINE\\').replace(/^HKCU\\/i, 'HKEY_CURRENT_USER\\'))} -Recurse -Force`
      : `Remove-Item -LiteralPath ${q(it.caminho)} -Recurse -Force`).join('; ');
    const enc = Buffer.from(`$ErrorActionPreference='Continue'; ${cmds}`, 'utf16le').toString('base64');
    const fora = `try { $p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${enc}'; exit $p.ExitCode } catch { exit 1223 }`;
    try { await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', fora], { windowsHide: true, timeout: 10 * 60_000 }); } catch (e: any) {
      if (e?.code === 1223) res.falhas.push('Pedido de permissão de administrador recusado: alguns itens ficaram');
    }
    for (const it of admin) {
      const sumiu = it.tipo === 'registro' ? !(await ctx.chaveExiste(it.caminho)) : !existsSync(it.caminho);
      if (sumiu) { res.apagados++; res.liberados += it.bytes; if (it.tipo !== 'registro') pais.add(dirname(it.caminho)); }
      else if (!res.falhas.some((f) => f.startsWith('Pedido'))) res.falhas.push(`${it.caminho}: não consegui apagar`);
    }
  }
  // pastas que ficaram vazias (ex.: LocalLow\Empresa, a pasta do jogo no Menu Iniciar)
  for (const p of pais) if (podeApagar(p, ctx)) await rmdir(p).catch(() => undefined);
  return res;
}
