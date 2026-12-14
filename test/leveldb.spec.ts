import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLevelDb, snappyDecompress } from '../src/main/store/leveldb';
import { copiaBancoAberto } from '../src/main/store/sources';

describe('LevelDB', () => {
  it('Snappy: literal e cópia', () => {
    // "abcabcabcabc": literal "abc" + cópia (offset 3, tamanho 9)
    const comp = Buffer.from([12, (2 << 2) | 0, 0x61, 0x62, 0x63, ((9 - 4) << 2) | 1 | (0 << 5), 3]);
    expect(snappyDecompress(comp).toString()).toBe('abcabcabcabc');
  });

  const hydra = join(process.env.APPDATA ?? '', 'hydralauncher', 'hydra-db');
  it.skipIf(!existsSync(hydra))('lê as fontes do Hydra a partir de uma cópia', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'niwgl-hydra-'));
    try {
      copiaBancoAberto(hydra, tmp);
      const db = readLevelDb(tmp);
      const sources = [...db].filter(([k]) => k.startsWith('!downloadSources!')).map(([, v]) => JSON.parse(v.toString('utf8')));
      expect(sources.length).toBeGreaterThan(0);
      for (const s of sources) expect(s.url).toMatch(/^https?:\/\//);
      console.log('fontes do Hydra:', sources.map((s) => `${s.name} → ${s.url}`).join(' | '));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
