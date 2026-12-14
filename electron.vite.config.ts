import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

/**
 * Chaves da IGDB (Twitch) para o "tempo para zerar": vêm de segredos/igdb.json (fora do git) e entram
 * embaralhadas no programa (XOR com uma chave e base64), para não aparecerem como texto nos arquivos.
 * Sem o arquivo, o recurso fica desligado.
 */
function chavesIgdb(): string {
  const f = resolve('segredos/igdb.json');
  if (!existsSync(f)) return '';
  const { id, segredo } = JSON.parse(readFileSync(f, 'utf8'));
  const chave = 'niw-launcher-ttb';
  const t = Buffer.from(`${id}:${segredo}`, 'utf8').map((b, i) => b ^ chave.charCodeAt(i % chave.length));
  return Buffer.from(t).toString('base64');
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: { alias: { '@shared': resolve('src/shared') } },
    define: { __IGDB__: JSON.stringify(chavesIgdb()) },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: { rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].cjs' } } },
  },
  renderer: {
    resolve: { alias: { '@shared': resolve('src/shared') } },
    plugins: [react()],
  },
});
