// Exceção no Windows Defender para as pastas de repacks (pedido do usuário; o Windows pede permissão de
// administrador). Repacks costumam ter cracks que o antivírus apaga por engano no meio da instalação.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * Adiciona as pastas às exceções do Defender. Abre um PowerShell como administrador (o Windows mostra o
 * pedido de permissão). Retorna false se o usuário recusar o pedido.
 */
export async function addDefenderExclusions(paths: string[]): Promise<{ ok: boolean; message: string }> {
  if (!paths.length) return { ok: false, message: 'Nenhuma pasta' };
  const inner = `Add-MpPreference -ExclusionPath ${paths.map(q).join(',')}`;
  const encoded = Buffer.from(inner, 'utf16le').toString('base64');
  // PowerShell comum (sem janela) que pede para abrir outro como administrador e espera o resultado
  const outer = `try { $p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; exit $p.ExitCode } catch { exit 1223 }`;
  try {
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', outer], { windowsHide: true, timeout: 5 * 60_000 });
    return { ok: true, message: `Exceção adicionada no Windows Defender: ${paths.join(', ')}` };
  } catch (e: any) {
    if (e?.code === 1223) return { ok: false, message: 'Pedido de permissão recusado: a exceção não foi adicionada' };
    return { ok: false, message: `Não consegui adicionar a exceção (código ${e?.code ?? '?'})` };
  }
}

/** Exceções atuais do Defender, quando o Windows deixa ler (sem administrador ele pode esconder: null). */
export async function readDefenderExclusions(): Promise<string[] | null> {
  try {
    const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-MpPreference).ExclusionPath -join "`n"'], { windowsHide: true, timeout: 30_000 });
    const list = stdout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
    if (list.some((x) => /^N\/A/i.test(x))) return null;
    return list;
  } catch {
    return null;
  }
}

/** A pasta já está coberta por uma exceção (ela mesma ou uma pasta-mãe)? */
export function isCovered(folder: string, exclusions: string[]): boolean {
  const norm = (p: string) => p.toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '') + '\\';
  const f = norm(folder);
  return exclusions.some((e) => f.startsWith(norm(e)));
}
