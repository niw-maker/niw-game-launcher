// Feedback: monta um relato (issue) já preenchido no GitHub do projeto e abre no navegador.
// O repositório é público: o nome de usuário do Windows é escondido nos caminhos do registro de erros.
import { app } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { release, userInfo } from 'node:os';
import { join } from 'node:path';
import { REPO } from './updater';

export interface FeedbackInput { kind: 'bug' | 'sugestao'; text: string; includeTech: boolean }

/** Tira o nome do usuário dos caminhos (C:\Users\<nome>\ → %USERPROFILE%\). */
export function hideUser(text: string, user = userInfo().username): string {
  if (!user) return text;
  const esc = user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`([A-Za-z]:[\\\\/]+Users[\\\\/]+)${esc}`, 'gi'), '%USERPROFILE%').replace(new RegExp(esc, 'gi'), '<usuário>');
}

export function buildIssueUrl(input: FeedbackInput, logDir: string): string {
  const title = (input.kind === 'bug' ? '[Bug] ' : '[Sugestão] ') + input.text.trim().split('\n')[0].slice(0, 80);
  let body = `${input.text.trim()}\n`;
  if (input.includeTech) {
    const logFile = join(logDir, 'main.log');
    const tail = existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').slice(-40).join('\n') : '(sem registro)';
    body += `\n---\n**Versão:** ${app.getVersion()}${process.env.PORTABLE_EXECUTABLE_FILE ? ' (portátil)' : ''}\n**Windows:** ${release()}\n\n<details><summary>Últimas linhas do registro de erros</summary>\n\n\`\`\`\n${hideUser(tail).slice(-4500)}\n\`\`\`\n</details>\n`;
  }
  const params = new URLSearchParams({ title, body, labels: input.kind === 'bug' ? 'bug' : 'enhancement' });
  return `https://github.com/${REPO}/issues/new?${params}`;
}
