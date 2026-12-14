// Atualização pelo GitHub (releases do repositório público) e atalhos do .exe portátil.
import { app, shell } from 'electron';
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { UpdateInfo } from '@shared/types';
import { isNewer } from '@shared/version';

export const REPO = 'niw-maker/niw-game-launcher';

export function portableExe(): string | null { return process.env.PORTABLE_EXECUTABLE_FILE || null; }

export async function checkForUpdate(): Promise<UpdateInfo> {
  const current = app.getVersion();
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'NiwGameLauncher' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) throw new Error(r.status === 404 ? 'nenhuma versão publicada encontrada' : `GitHub respondeu HTTP ${r.status}`);
  const j: any = await r.json();
  const latest = String(j.tag_name ?? '').replace(/^v/, '');
  const want = portableExe() ? /portable\.exe$/i : /setup\.exe$/i;
  const asset = (j.assets ?? []).find((a: any) => want.test(a.name));
  return {
    current,
    latest,
    available: !!latest && isNewer(latest, current) && !!asset,
    notes: String(j.body ?? '').slice(0, 4000),
    assetUrl: asset?.browser_download_url ?? null,
    assetSize: asset?.size ?? null,
    portable: !!portableExe(),
  };
}

/** Baixa a versão nova e troca o launcher por ela (o app fecha e reabre sozinho). */
export async function downloadAndInstall(info: UpdateInfo, onProgress: (pct: number) => void): Promise<void> {
  if (!info.assetUrl) throw new Error('A versão nova não tem o arquivo para este tipo de instalação');
  const dir = join(tmpdir(), 'niwgl-update');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, info.portable ? `NiwGameLauncher-${info.latest}-portable.exe` : `NiwGameLauncher-${info.latest}-setup.exe`);
  const r = await fetch(info.assetUrl, { headers: { 'User-Agent': 'NiwGameLauncher' } });
  if (!r.ok || !r.body) throw new Error(`Download falhou: HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length') ?? info.assetSize ?? 0);
  let done = 0;
  const src = Readable.fromWeb(r.body as any);
  src.on('data', (c: Buffer) => { done += c.length; if (total) onProgress(Math.min(100, (done / total) * 100)); });
  await pipeline(src, createWriteStream(file));

  if (info.portable) {
    const target = portableExe()!;
    // Um PowerShell escondido espera este launcher fechar, troca o .exe e abre a versão nova.
    // Só usa comandos internos do PowerShell: o .cmd antigo chamava tasklist/find/timeout, que abriam
    // janelas de terminal piscando e chegaram a travar no "find".
    // O .exe portátil é um desempacotador (processo pai) que só solta o arquivo depois que o app fecha:
    // espera os dois processos e tenta mover por até 60 s.
    const script = join(dir, 'trocar.ps1');
    const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
    writeFileSync(script, '﻿' + [
      `$ErrorActionPreference = 'SilentlyContinue'`,
      `foreach ($id in @(${process.pid}, ${process.ppid})) { Wait-Process -Id $id -Timeout 120 }`,
      `$ok = $false`,
      `for ($i = 0; $i -lt 60 -and -not $ok; $i++) {`,
      `  try { Move-Item -LiteralPath ${q(file)} -Destination ${q(target)} -Force -ErrorAction Stop; $ok = $true } catch { Start-Sleep -Seconds 1 }`,
      `}`,
      `Start-Process -FilePath ${q(target)}`,
      `Remove-Item -LiteralPath ${q(join(dir, 'trocar.vbs'))} -Force`,
      `Remove-Item -LiteralPath $MyInvocation.MyCommand.Path -Force`,
    ].join('\r\n'), 'utf8');
    // Quem abre o PowerShell é o wscript (sem janela), com a janela escondida (estilo 0):
    // - um PowerShell filho comum morre junto com o launcher (o Node põe os filhos num "job" do Windows);
    // - um PowerShell "desacoplado" fica sem console e sai sem rodar o script.
    const vbs = join(dir, 'trocar.vbs');
    writeFileSync(vbs, `CreateObject("WScript.Shell").Run "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File ""${script}""", 0, False\r\n`, 'utf8');
    spawn('wscript.exe', ['//B', '//Nologo', vbs], { detached: true, stdio: 'ignore', windowsHide: true, cwd: dirname(target) }).unref();
  } else {
    // instalador NSIS: silencioso, na mesma pasta, e abre o launcher no fim
    spawn(file, ['/S', '--updated', '--force-run'], { detached: true, stdio: 'ignore' }).unref();
  }
  setTimeout(() => app.exit(0), 500);
}

/**
 * Onde os atalhos devem apontar: o .exe portátil (o arquivo que o usuário guarda) ou o instalado.
 * Nunca o .exe descompactado na pasta temporária: ela muda a cada abertura e o atalho fica sem ícone.
 */
function alvoDosAtalhos(): string | null {
  const t = portableExe() ?? process.execPath;
  return t.toLowerCase().startsWith(tmpdir().toLowerCase()) ? null : t;
}

const atalhosDoLauncher = () => [
  join(app.getPath('desktop'), 'Niw Game Launcher.lnk'),
  join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Niw Game Launcher.lnk'),
];

/** Cria atalhos do launcher (usado pelo .exe portátil). */
export function createShortcuts(where: { desktop: boolean; startMenu: boolean }): string[] {
  const target = alvoDosAtalhos();
  if (!target) return [];
  const made: string[] = [];
  const opts = { target, cwd: dirname(target), description: 'Niw Game Launcher', icon: target, iconIndex: 0, appUserModelId: 'com.niw.gamelauncher' };
  const [desk, menu] = atalhosDoLauncher();
  if (where.desktop && shell.writeShortcutLink(desk, existsSync(desk) ? 'replace' : 'create', opts)) made.push(desk);
  if (where.startMenu) {
    mkdirSync(dirname(menu), { recursive: true });
    if (shell.writeShortcutLink(menu, existsSync(menu) ? 'replace' : 'create', opts)) made.push(menu);
  }
  return made;
}

/**
 * Ao abrir: corrige os atalhos do launcher que apontam para um .exe que não existe mais ou para a pasta temporária
 * (o Windows "conserta" atalho quebrado apontando para outro .exe de mesmo nome na Temp; a barra de tarefas pega o
 * ícone do atalho do Menu Iniciar e fica em branco).
 */
export function corrigeAtalhos(): string[] {
  const target = alvoDosAtalhos();
  if (!target) return [];
  const corrigidos: string[] = [];
  for (const p of atalhosDoLauncher()) {
    if (!existsSync(p)) continue;
    let atual = '';
    try { atual = shell.readShortcutLink(p).target; } catch { continue; }
    const quebrado = !atual || !existsSync(atual) || atual.toLowerCase().startsWith(tmpdir().toLowerCase());
    if (quebrado && atual.toLowerCase() !== target.toLowerCase()) {
      const ok = shell.writeShortcutLink(p, 'replace', { target, cwd: dirname(target), description: 'Niw Game Launcher', icon: target, iconIndex: 0, appUserModelId: 'com.niw.gamelauncher' });
      if (ok) corrigidos.push(p);
    }
  }
  return corrigidos;
}
