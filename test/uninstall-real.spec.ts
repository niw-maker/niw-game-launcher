// Busca de restos num jogo de verdade deste PC, só lendo (NIWGL_DESINSTALAR=<pasta do jogo>). Não apaga nada.
import { readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ambientePadrao, chaveExiste, lerEntradasDesinstalacao, procurarRestos } from '../src/main/uninstall';

const pasta = process.env.NIWGL_DESINSTALAR;

describe.skipIf(!pasta)('desinstalação: busca num jogo real (só leitura)', () => {
  it('lista os restos', async () => {
    const exe = readdirSync(pasta!).find((f) => /\.exe$/i.test(f) && !/unins|setup|crash/i.test(f)) ?? null;
    const itens = await procurarRestos(
      { nome: process.env.NIWGL_DESINSTALAR_NOME ?? basename(pasta!), fonte: 'pasta', pasta: pasta!, exe: exe ? join(pasta!, exe) : null, steamAppId: Number(process.env.NIWGL_DESINSTALAR_APPID) || null, saves: [], savesRegistro: [] },
      { amb: ambientePadrao(), protegidas: [join(pasta!, '..')], outrosJogos: [], pastaSavesGuardados: join(pasta!, '..', '_guardados_teste'), alvoAtalho: () => null, entradasDesinstalacao: lerEntradasDesinstalacao, chaveExiste },
    );
    for (const x of itens) console.log(`${x.tipo.padEnd(10)} ${(x.bytes / 1024 ** 2).toFixed(1).padStart(9)} MB ${x.admin ? '[admin] ' : ''}${x.caminho}`);
    expect(itens.length).toBeGreaterThan(0);
  }, 120_000);
});
