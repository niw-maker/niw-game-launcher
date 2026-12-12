import { createServer, type Server } from 'node:http';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import yazl from 'yazl';
import { Db } from '../src/main/db';
import { StoreSources, groupKey, parseHydraSource, sizeToBytes } from '../src/main/store/sources';
import { Downloader, fileNameFrom, resolveUri, uriRank } from '../src/main/store/downloader';

const TMP = join(__dirname, 'tmp', 'store');

const SOURCE = JSON.stringify({
  name: 'Fonte Teste',
  downloads: [
    { title: 'Hades Free Download (v1.38290)', uris: ['https://1fichier.com/?x', 'https://pixeldrain.com/u/abc123'], uploadDate: '2025-01-10T00:00:00Z', fileSize: '15.2 GB' },
    { title: 'Hades II Free Download (Build 18000000)', uris: ['magnet:?xt=urn:btih:abc'], uploadDate: '2025-06-01T00:00:00Z', fileSize: '10 GB' },
    { title: 'Hades – v1.38290 + Bonus OST', uris: ['https://www.mediafire.com/file/zzz/hades.rar/file'], uploadDate: '2025-02-01T00:00:00Z', fileSize: '800 MB' },
    { title: 'Item quebrado', uris: [] },
  ],
});

describe('fontes do Hydra', () => {
  it('lê o formato e ignora itens sem link', () => {
    const s = parseHydraSource(SOURCE);
    expect(s.name).toBe('Fonte Teste');
    expect(s.downloads).toHaveLength(3);
    expect(() => parseHydraSource('{"x":1}')).toThrow();
  });

  it('agrupa versões do mesmo jogo e separa continuações', () => {
    expect(groupKey('Hades Free Download (v1.38290)')).toBe('hades');
    expect(groupKey('Hades – v1.38290 + Bonus OST')).toBe('hades');
    expect(groupKey('Hades II Free Download (Build 18000000)')).toBe('hades ii');
    expect(groupKey('Cyberpunk 2077: Ultimate Edition, v2.31 + All DLCs')).toBe('cyberpunk 2077 ultimate edition');
  });

  it('tamanho em bytes', () => {
    expect(sizeToBytes('15.2 GB')).toBe(Math.round(15.2 * 1024 ** 3));
    expect(sizeToBytes('800 MB')).toBe(800 * 1024 ** 2);
    expect(sizeToBytes('?')).toBeNull();
  });

  it('busca agrupada, com o nome exato primeiro', () => {
    const db = new Db(':memory:');
    const st = new StoreSources(db);
    const id = st.add('https://exemplo.com/fonte.json');
    st.saveItems(id, parseHydraSource(SOURCE));
    const res = st.search('hades');
    expect(res.map((g) => g.key)).toEqual(['hades', 'hades ii']);
    st.saveItems(st.add('https://exemplo.com/2.json'), parseHydraSource(JSON.stringify({ name: 'b', downloads: [{ title: 'Shades of Doom', uris: ['https://x/y.zip'] }] })));
    expect(st.search('hades').map((g) => g.key)).not.toContain('shades of doom');
    expect(res[0].options).toHaveLength(2);
    expect(res[0].options[0].title).toMatch(/Bonus OST/); // mais recente primeiro
    st.setEnabled(id, false);
    expect(st.search('hades')).toHaveLength(0);
  });
});

describe('links', () => {
  it('ordem de preferência', () => {
    const uris = ['magnet:?xt=1', 'https://1fichier.com/?x', 'https://pixeldrain.com/u/a', 'https://www.mediafire.com/file/x/y'];
    expect([...uris].sort((a, b) => uriRank(a) - uriRank(b))[0]).toBe('https://pixeldrain.com/u/a');
  });

  it('resolve pixeldrain, mediafire e magnet', async () => {
    expect(await resolveUri('https://pixeldrain.com/u/fzEynAP6')).toEqual({ kind: 'http', url: 'https://pixeldrain.com/api/file/fzEynAP6?download', host: 'pixeldrain' });
    expect((await resolveUri('magnet:?xt=urn:btih:x')).kind).toBe('externo');
    const fakeFetch = (async () => new Response('<a class="input popsok" aria-label="Download file" href="https://download1234.mediafire.com/abc/hades.rar">')) as unknown as typeof fetch;
    expect(await resolveUri('https://www.mediafire.com/file/zzz/hades.rar/file', fakeFetch)).toEqual({ kind: 'http', url: 'https://download1234.mediafire.com/abc/hades.rar', host: 'mediafire' });
    expect((await resolveUri('https://1fichier.com/?x')).kind).toBe('externo');
  });

  it('nome do arquivo', () => {
    expect(fileNameFrom('attachment; filename="Jogo v1.0.zip"', 'https://x/y')).toBe('Jogo v1.0.zip');
    expect(fileNameFrom("attachment; filename*=UTF-8''Jogo%20%C3%A9.rar", 'https://x/y')).toBe('Jogo é.rar');
    expect(fileNameFrom(null, 'https://x/pasta/a%3Ab.zip')).toBe('a_b.zip');
  });
});

describe('downloader (servidor local)', () => {
  let server: Server;
  let base = '';
  let zipBuf: Buffer;
  const big = Buffer.alloc(3 * 1024 * 1024, 1);
  let slow = true;

  beforeAll(async () => {
    zipBuf = await new Promise<Buffer>((ok) => {
      const z = new yazl.ZipFile();
      z.addBuffer(Buffer.from('instalador falso'), 'Jogo Teste/setup.exe');
      const chunks: Buffer[] = [];
      z.outputStream.on('data', (c: Buffer) => chunks.push(c)).on('end', () => ok(Buffer.concat(chunks)));
      z.end();
    });
    server = createServer((req, res) => {
      const body = req.url?.startsWith('/jogo.zip') ? zipBuf : big;
      const range = req.headers.range?.match(/bytes=(\d+)-/);
      const start = range ? Number(range[1]) : 0;
      res.writeHead(range ? 206 : 200, {
        'Content-Length': body.length - start,
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${req.url?.startsWith('/jogo.zip') ? 'Jogo Teste.zip' : 'grande.bin'}"`,
      });
      // manda devagar para dar tempo de pausar
      let pos = start;
      const send = () => {
        if (pos >= body.length) { res.end(); return; }
        const next = Math.min(body.length, pos + 64 * 1024);
        res.write(body.subarray(pos, next));
        pos = next;
        setTimeout(send, slow ? 60 : 0);
      };
      send();
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(() => { server.close(); rmSync(TMP, { recursive: true, force: true }); });

  const waitFor = async (fn: () => boolean, ms = 20_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (fn()) return; await new Promise((ok) => setTimeout(ok, 100)); }
    throw new Error('tempo esgotado');
  };

  it('baixa, pausa, continua de onde parou e confere o arquivo', async () => {
    const db = new Db(':memory:');
    const dl = new Downloader(db, () => TMP);
    const { id } = await dl.add('Arquivo grande', 'teste', [`${base}/grande.bin`]);
    await waitFor(() => (dl.list()[0].done > 512 * 1024));
    dl.pause(id!);
    await waitFor(() => dl.list()[0].status === 'pausado');
    const partial = dl.list()[0].done;
    expect(partial).toBeLessThan(big.length);
    slow = false;
    dl.resume(id!);
    await waitFor(() => dl.list()[0].status === 'concluído');
    const d = dl.list()[0];
    expect(d.done).toBe(big.length);
    expect(readFileSync(d.file!).equals(big)).toBe(true);
  });

  it('descompacta o .zip com o tar do Windows e acha o setup.exe', async () => {
    const db = new Db(':memory:');
    const dl = new Downloader(db, () => TMP);
    const { id } = await dl.add('Jogo Teste', 'teste', [`${base}/jogo.zip`]);
    await waitFor(() => dl.list()[0].status === 'concluído', 30_000);
    const d = dl.list()[0];
    expect(d.extractedDir).toBeTruthy();
    expect(existsSync(join(d.extractedDir!, 'Jogo Teste', 'setup.exe'))).toBe(true);
    expect(dl.findInstaller(id!)).toBe(join(d.extractedDir!, 'Jogo Teste', 'setup.exe'));
  });
});
