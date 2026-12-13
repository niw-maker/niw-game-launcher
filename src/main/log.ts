// Registro de erros em arquivo (%APPDATA%\NiwGameLauncher\logs\main.log), para entender problemas que o usuário relata.
// Erros não tratados vão para o arquivo em vez de abrir a caixa de erro do Electron, que deixava o processo
// vivo e invisível (e a próxima abertura do launcher não mostrava a janela).
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

let file: string | null = null;

export function initLog(dir: string) {
  mkdirSync(dir, { recursive: true });
  file = join(dir, 'main.log');
  try { if (statSync(file).size > 2_000_000) renameSync(file, join(dir, 'main.old.log')); } catch { /* ainda não existe */ }
  const origError = console.error.bind(console);
  console.error = (...args: unknown[]) => { write('ERRO', args); origError(...args); };
  process.on('uncaughtException', (e) => write('EXCEÇÃO', [e]));
  process.on('unhandledRejection', (e) => write('PROMESSA', [e]));
  write('INÍCIO', [`versão ${process.env.npm_package_version ?? ''}`.trim()]);
}

export function write(level: string, args: unknown[]) {
  if (!file) return;
  const text = args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack ?? ''}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
  try { appendFileSync(file, `[${new Date().toISOString()}] ${level} ${text}\n`); } catch { /* disco cheio etc. */ }
}
