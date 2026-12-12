// Teste opcional do torrent de verdade (filme livre "Sintel", Creative Commons). Só roda com NIWGL_TORRENT=1.
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Db } from '../src/main/db';
import { Aria2 } from '../src/main/store/aria2';
import { Downloader } from '../src/main/store/downloader';

const TMP = join(__dirname, 'tmp', 'torrent');
const EXE = join(__dirname, '..', 'resources', 'bin', 'aria2c.exe');
const SINTEL = 'magnet:?xt=urn:btih:08ada5a7a6183aae1e09d831df6748d566095a10&dn=Sintel&tr=udp%3A%2F%2Fexplodie.org%3A6969&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337&tr=wss%3A%2F%2Ftracker.webtorrent.dev&ws=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2F&xs=https%3A%2F%2Fwebtorrent.io%2Ftorrents%2Fsintel.torrent';

describe.skipIf(!process.env.NIWGL_TORRENT || !existsSync(EXE))('torrent real (aria2)', () => {
  it('baixa, pausa, continua e apaga', async () => {
    rmSync(TMP, { recursive: true, force: true });
    mkdirSync(TMP, { recursive: true });
    const db = new Db(':memory:');
    const aria2 = new Aria2(EXE, join(TMP, 'sessao.txt'), () => TMP);
    const dl = new Downloader(db, () => TMP, aria2);
    const wait = async (fn: () => boolean, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (fn()) return true; await new Promise((ok) => setTimeout(ok, 500)); }
      return false;
    };
    try {
      const { id } = await dl.add('Sintel (teste)', 'teste', [SINTEL]);
      expect(id).toBeTruthy();
      const got = await wait(() => dl.list()[0].done > 2_000_000, 150_000);
      const d1 = dl.list()[0];
      console.log('progresso:', d1.status, d1.done, '/', d1.total, 'velocidade', d1.speed, 'arquivo', d1.file);
      expect(got).toBe(true);
      dl.pause(id!);
      await wait(() => dl.list()[0].status === 'pausado', 10_000);
      expect(dl.list()[0].status).toBe('pausado');
      const paused = dl.list()[0].done;
      dl.resume(id!);
      expect(await wait(() => dl.list()[0].done > paused + 500_000, 90_000)).toBe(true);
      await dl.remove(id!, true);
      expect(existsSync(join(TMP, 'Sintel'))).toBe(false);
      expect(dl.list()).toHaveLength(0);
    } finally {
      await dl.stopAll();
      await new Promise((ok) => setTimeout(ok, 1500));
      rmSync(TMP, { recursive: true, force: true });
    }
  }, 300_000);
});
