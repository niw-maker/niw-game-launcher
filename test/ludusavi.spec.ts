import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import yauzl from 'yauzl';
import { Db } from '../src/main/db';
import { SaveService } from '../src/main/saves/engine';
import { importLudusavi, listLudusaviBackups, matchGame, parseMapping } from '../src/main/saves/ludusavi';

const TMP = join(__dirname, 'tmp', 'ludusavi');
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

function zipEntries(file: string): Promise<Map<string, Buffer>> {
  return new Promise((ok, fail) => yauzl.open(file, { lazyEntries: true }, (err, z) => {
    if (err || !z) return fail(err);
    const out = new Map<string, Buffer>();
    z.on('entry', (e: yauzl.Entry) => z.openReadStream(e, (e2, s) => {
      if (e2 || !s) return fail(e2);
      const c: Buffer[] = [];
      s.on('data', (d: Buffer) => c.push(d)).on('end', () => { out.set(e.fileName, Buffer.concat(c)); z.readEntry(); });
    }));
    z.on('end', () => ok(out));
    z.readEntry();
  }));
}

describe('backups do Ludusavi', () => {
  it('lê o mapping.yaml e acha os arquivos espelhados', () => {
    const folder = join(TMP, 'falso', 'Jogo_ Teste');
    mkdirSync(join(folder, 'drive-C', 'Users', 'X', 'Saves'), { recursive: true });
    writeFileSync(join(folder, 'drive-C', 'Users', 'X', 'Saves', 'slot1.sav'), 'progresso');
    const map = `---
name: "Jogo: Teste"
drives:
  drive-C: "C:"
backups:
  - name: "."
    when: "2026-04-22T09:54:33.601973500Z"
    os: windows
    files:
      "C:/Users/X/Saves/slot1.sav":
        hash: abc
        size: 9
    registry:
    children: []
`;
    const b = parseMapping(map, folder)!;
    expect(b.name).toBe('Jogo: Teste');
    expect(b.when).toBe(Date.parse('2026-04-22T09:54:33.601Z'));
    expect(b.files).toHaveLength(1);
    expect(b.files[0].path).toBe('C:\\Users\\X\\Saves\\slot1.sav');
    expect(readFileSync(b.files[0].source!, 'utf8')).toBe('progresso');
    expect(b.registry).toBeNull();
    expect(matchGame({ ...b, name: 'Jogo_ Teste' }, [{ id: 1, name: 'Jogo: Teste', missing: 0 } as any])?.id).toBe(1);
  });

  const real = 'C:\\Users\\Lucas\\ludusavi-backup';
  it.skipIf(!existsSync(real))('converte os backups reais do Lucas sem perder nenhum byte (cópia, só leitura)', async () => {
    const backups = listLudusaviBackups(real);
    expect(backups.length).toBeGreaterThan(10);
    const db = new Db(':memory:');
    for (const b of backups) db.insertGame({ name: b.name.replace(/_/g, ':'), source: 'playnite', installDir: `D:\\Jogos\\${b.name}` });
    const saves = new SaveService(db, { find: () => null } as any, join(TMP, 'saves'), [], () => []);
    const r = await importLudusavi(db, saves, real);
    expect(r.unmatched).toEqual([]); // aqui todos têm jogo; os sem jogo viram "não instalados"
    expect(r.imported.length).toBe(backups.length);
    // importar de novo não duplica
    expect((await importLudusavi(db, saves, real)).already).toBe(backups.length);
    // confere cada arquivo de cada pacote com o hash sha1 que o Ludusavi gravou no mapping.yaml
    let checked = 0;
    for (const b of backups) {
      const mapping = readFileSync(join(b.folder, 'mapping.yaml'), 'utf8');
      const g = db.rawGames().find((x) => String(x.name) === b.name.replace(/_/g, ':'))!;
      const name = saves.localVersions(g)[0];
      const entries = await zipEntries(join(TMP, 'saves', (saves as any).localDir(g).split(/[\\/]/).pop(), name));
      const meta = JSON.parse(entries.get('meta.json')!.toString('utf8'));
      for (const f of meta.files) {
        const original = f.path.replace(/\\/g, '/');
        const hash = mapping.split(`"${original}":`)[1]?.match(/hash:\s*(\w+)/)?.[1];
        const got = createHash('sha1').update(entries.get(f.zip)!).digest('hex');
        expect(got).toBe(hash);
        checked++;
      }
      if (b.registry) expect([...entries.keys()].some((k) => k.startsWith('registro/'))).toBe(true);
    }
    console.log(`Ludusavi: ${backups.length} jogos, ${checked} arquivos conferidos pelo hash`);
  }, 120_000);
});
