// Abre um jogo. Na v0.1: exe/.bat/atalho direto, ou steam://rungameid pela Steam principal.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { shell } from 'electron';
import type { GameRow } from './db';

/** Troca o jeito de abrir um .exe (o Niw Input abre o jogo pelo injetor). null = abre normal. */
export type ExeWrapper = (r: GameRow, exe: string, args: string[], cwd: string) => Promise<{ file: string; args: string[]; env: NodeJS.ProcessEnv } | null>;
let exeWrapper: ExeWrapper | null = null;
export function setExeWrapper(w: ExeWrapper | null) { exeWrapper = w; }

/** Divide argumentos respeitando aspas. */
export function splitArgs(s: string | null): string[] {
  if (!s) return [];
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2]);
  return out;
}

export async function launchRaw(r: GameRow): Promise<{ ok: boolean; message?: string }> {
  const exe = (r.exe_path as string | null) ?? null;
  if (exe) {
    if (!existsSync(exe)) return { ok: false, message: `Arquivo não encontrado: ${exe}` };
    const cwd = (r.work_dir as string | null) && existsSync(String(r.work_dir)) ? String(r.work_dir) : dirname(exe);
    if (/\.(bat|cmd)$/i.test(exe)) {
      spawn('cmd.exe', ['/c', exe, ...splitArgs(r.args as string | null)], { cwd, detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return { ok: true };
    }
    if (/\.exe$/i.test(exe)) {
      try {
        const args = splitArgs(r.args as string | null);
        const w = (r as any).__semNiwInput ? null : (await exeWrapper?.(r, exe, args, cwd)) ?? null;
        if (w) {
          // abre pelo injetor do Niw Input; se não der (ex.: jogo pede administrador), abre normal
          const erro = await new Promise<string | null>((ok) => {
            const p = spawn(w.file, w.args, { cwd, windowsHide: true, env: w.env });
            let out = '';
            p.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
            p.once('error', (e) => ok(String(e.message)));
            p.once('exit', (code) => ok(code === 0 && /pid=\d+/.test(out) ? null : (out.match(/erro=(.*)/)?.[1]?.trim() || `código ${code}`)));
          });
          if (!erro) return { ok: true };
          const normal = await launchRaw({ ...r, __semNiwInput: true } as GameRow);
          return normal.ok ? { ok: true, message: `Abriu sem o Niw Input (${erro})` } : normal;
        }
        const child = spawn(exe, args, { cwd, detached: true, stdio: 'ignore' });
        await new Promise<void>((ok, fail) => {
          child.once('spawn', () => ok());
          child.once('error', fail);
        });
        child.unref();
        return { ok: true };
      } catch (e: any) {
        // EACCES/elevação: deixa o Windows abrir (mostra o pedido de administrador)
        if (e?.code === 'EACCES' || e?.errno === -4092 || /elevation|740/i.test(String(e?.message))) {
          const err = await shell.openPath(exe);
          return err ? { ok: false, message: err } : { ok: true };
        }
        return { ok: false, message: String(e?.message ?? e) };
      }
    }
    const err = await shell.openPath(exe); // .lnk, .url
    return err ? { ok: false, message: err } : { ok: true };
  }
  if (r.steam_appid != null) {
    await shell.openExternal(`steam://rungameid/${r.steam_appid}`);
    return { ok: true };
  }
  return { ok: false, message: 'Este jogo não tem executável configurado' };
}
