// Downloads feitos pela janela de navegador do launcher (sites como o gofile): o Downloader assume o item.
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Db } from '../src/main/db';
import { Downloader, type ItemNavegador } from '../src/main/store/downloader';

const R = mkdtempSync(join(tmpdir(), 'niwnav-'));

/** Item de download falso, no formato do DownloadItem do Electron. */
function itemFalso(nome: string, total: number) {
  const ev = new EventEmitter();
  let caminho = '', recebido = 0, cancelado = false;
  const item: ItemNavegador & { avanca(n: number): void; termina(): void } = {
    getFilename: () => nome, getURL: () => 'https://exemplo.test/arquivo', getTotalBytes: () => total, getReceivedBytes: () => recebido,
    getSavePath: () => caminho, setSavePath: (p) => { caminho = p; }, pause: () => undefined, resume: () => undefined,
    cancel: () => { cancelado = true; ev.emit('done', {}, 'cancelled'); }, canResume: () => !cancelado,
    on: (e: any, f: any) => ev.on(e, f),
    avanca: (n) => { recebido = n; ev.emit('updated', {}, 'progressing'); },
    termina: () => { writeFileSync(caminho, 'x'.repeat(total)); recebido = total; ev.emit('done', {}, 'completed'); },
  };
  return item;
}

describe('downloads pela janela de navegador', () => {
  const db = new Db(join(R, 'teste.db'));
  const dl = new Downloader(db, () => join(R, 'Repacks'));
  afterAll(() => { db.sql.close(); rmSync(R, { recursive: true, force: true }); });

  it('assume o download do jogo: pasta de repacks, progresso e concluído no fim', async () => {
    const it1 = itemFalso('Jogo.Teste-OFME.rar.bin', 100);
    const terminou = new Promise((ok) => dl.once('done', ok));
    const id = dl.adotar('Jogo Teste', 'fonte', 'https://gofile.io/d/abc', it1)!;
    expect(id).toBeGreaterThan(0);
    expect(it1.getSavePath()).toBe(join(R, 'Repacks', 'Jogo.Teste-OFME.rar.bin'));
    let d = dl.list().find((x) => x.id === id)!;
    expect(d).toMatchObject({ kind: 'navegador', status: 'baixando', title: 'Jogo Teste' });
    await new Promise((ok) => setTimeout(ok, 1100));
    it1.avanca(40);
    expect(dl.list().find((x) => x.id === id)!.done).toBe(40);
    it1.termina();
    await terminou;
    d = dl.list().find((x) => x.id === id)!;
    expect(d.status).toBe('concluído');
    expect(d.file).toBe(join(R, 'Repacks', 'Jogo.Teste-OFME.rar.bin'));
  });

  it('não sobrescreve arquivo com o mesmo nome', () => {
    const it2 = itemFalso('Jogo.Teste-OFME.rar.bin', 10);
    dl.adotar('Jogo Teste 2', 'fonte', 'https://gofile.io/d/def', it2);
    expect(it2.getSavePath()).toBe(join(R, 'Repacks', 'Jogo.Teste-OFME.rar (2).bin'));
  });

  it('bloqueia arquivo que não é de jogo (anúncio do site)', () => {
    const it3 = itemFalso('promo-instalador.msi', 10);
    expect(dl.adotar('Jogo', 'fonte', 'https://gofile.io/d/x', it3)).toBeNull();
    expect(it3.canResume()).toBe(false); // cancelado
  });

  it('cancelar pela aba Downloads cancela o item do navegador', async () => {
    const it4 = itemFalso('Outro.zip', 10);
    const id = dl.adotar('Outro', 'fonte', 'https://gofile.io/d/y', it4)!;
    await dl.remove(id, false);
    expect(it4.canResume()).toBe(false);
    expect(dl.list().some((x) => x.id === id)).toBe(false);
  });
});
