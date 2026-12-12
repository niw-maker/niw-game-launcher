import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { appliesToWindows, buildIndex, compactForWindows, parseManifest } from '../src/main/saves/manifest';

const SAMPLE = `---
"! That Bastard Is Trying To Steal Our Gold !":
  installDir:
    "! That Bastard Is Trying To Steal Our Gold !": {}
  registry:
    HKEY_CURRENT_USER/SOFTWARE/WTFOMGames/That Dick:
      tags:
        - config
        - save
  steam:
    id: 449940
Hades:
  cloud:
    steam: true
  files:
    "<home>/Library/Application Support/Supergiant Games/Hades":
      tags:
        - save
      when:
        - os: mac
    "<winDocuments>/Saved Games/Hades":
      tags:
        - config
        - save
      when:
        - os: windows
    "<winLocalAppData>/Packages/SupergiantGamesLLC.Hades/wgs":
      when:
        - os: windows
          store: microsoft
  id:
    steamExtra:
      - 1206340
  steam:
    id: 1145360
'It''s Quoted':
  files:
    <base>/save.dat: {}
`;

describe('manifesto de saves', () => {
  it('lê arquivos, registro, ids e filtra Windows', () => {
    const g = parseManifest(SAMPLE);
    expect(g.map((x) => x.name)).toEqual(['! That Bastard Is Trying To Steal Our Gold !', 'Hades', "It's Quoted"]);
    const hades = g[1];
    expect(hades.steamId).toBe(1145360);
    expect(hades.steamExtra).toEqual([1206340]);
    expect(hades.files[1]).toEqual({ path: '<winDocuments>/Saved Games/Hades', tags: ['config', 'save'], when: [{ os: 'windows' }] });
    expect(hades.files[2].when).toEqual([{ os: 'windows', store: 'microsoft' }]);
    expect(hades.files.filter(appliesToWindows).map((f) => f.path)).toEqual(['<winDocuments>/Saved Games/Hades']);
    expect(g[0].registry[0].path).toBe('HKEY_CURRENT_USER/SOFTWARE/WTFOMGames/That Dick');
    expect(g[2].files[0].path).toBe('<base>/save.dat');
    const idx = buildIndex(compactForWindows(g));
    expect(idx.bySteam.get(1206340)?.name).toBe('Hades');
    expect(idx.byName.get('its quoted')?.name).toBe("It's Quoted");
  });

  const local = join(process.env.APPDATA ?? '', 'ludusavi', 'manifest.yaml');
  it.skipIf(!existsSync(local))('lê o manifesto completo rápido (cópia local do Ludusavi, só leitura)', () => {
    const t0 = Date.now();
    const games = compactForWindows(parseManifest(readFileSync(local, 'utf8')));
    const ms = Date.now() - t0;
    const idx = buildIndex(games);
    expect(games.length).toBeGreaterThan(10_000);
    expect(ms).toBeLessThan(15_000);
    expect(idx.bySteam.get(1145360)?.files.some((f) => f.path.includes('Saved Games/Hades'))).toBe(true);
    // Cyberpunk 2077 e Ghost of Tsushima, que o Lucas joga como repack
    expect(idx.bySteam.get(1091500)?.files.length).toBeGreaterThan(0);
    expect(idx.bySteam.get(2215430)?.files.length).toBeGreaterThan(0);
    console.log(`manifesto: ${games.length} jogos com save no Windows em ${ms} ms`);
  });
});
