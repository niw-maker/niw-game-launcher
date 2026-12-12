import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { cleanGameName, nameSimilarity } from '../src/main/library/names';
import { findExeCandidates, isInstallerOnly } from '../src/main/library/exe';
import { resolvePlayniteAction, type PlayniteGame } from '../src/main/import/importers';
import { splitArgs } from '../src/main/launch';

const TMP = join(__dirname, 'tmp', 'library');

function fakeFile(path: string, sizeKb: number) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, Buffer.alloc(sizeKb * 1024));
}

afterAll(() => rmSync(TMP, { recursive: true, force: true }));

describe('limpeza de nomes', () => {
  it.each([
    ['Oxygen Not Included [DODI Repack]', 'Oxygen Not Included'],
    ['Cyberpunk 2077 v.2.31 (2020)', 'Cyberpunk 2077'],
    ["Marvel's.Spider-Man.2.Digital.Deluxe.Edition-InsaneRamZes", "Marvel's Spider-Man 2"],
    ['How.to.Fish.v1.0.10-OFME', 'How to Fish'],
    ['REANIMAL.Build.21884268', 'REANIMAL'],
    ['007.First.Light-InsaneRamZes', '007 First Light'],
    ['Ghost of Tsushima (2020-2024)', 'Ghost of Tsushima'],
    ['GTA San Andreas', 'GTA San Andreas'],
  ])('%s → %s', (raw, clean) => {
    expect(cleanGameName(raw)).toBe(clean);
  });

  it('similaridade', () => {
    expect(nameSimilarity('Ghost of Tsushima', 'Ghost of Tsushima VERSÃO DO DIRETOR')).toBeGreaterThan(0.6);
    expect(nameSimilarity("Marvel's Spider-Man 2", 'Marvel’s Spider-Man 2')).toBe(1);
    expect(nameSimilarity('Hades', 'Hades II')).toBeLessThan(1);
    expect(nameSimilarity('Cyberpunk 2077', 'Celeste')).toBeLessThan(0.3);
  });
});

describe('escolha do executável', () => {
  it('prefere o exe do jogo e ignora redist/crash/uninstall', () => {
    const g = join(TMP, 'Cyberpunk 2077 [DODI]');
    fakeFile(join(g, 'unins000.exe'), 3000);
    fakeFile(join(g, '_CommonRedist', 'vcredist_x64.exe'), 20000);
    fakeFile(join(g, 'bin', 'x64', 'Cyberpunk2077.exe'), 60000);
    fakeFile(join(g, 'bin', 'x64', 'CrashReporter.exe'), 9000);
    fakeFile(join(g, 'REDprelauncher.exe'), 4000);
    const c = findExeCandidates(g, 'Cyberpunk 2077');
    expect(c[0].path).toBe(join(g, 'bin', 'x64', 'Cyberpunk2077.exe'));
    expect(c.some((x) => /unins|vcredist|Crash/i.test(x.path))).toBe(false);
  });

  it('Unreal: aceita o -Win64-Shipping quando o nome bate', () => {
    const g = join(TMP, 'Invincible VS');
    fakeFile(join(g, 'TagFighter', 'Binaries', 'WinGDK', 'InvincibleVS-WinGDK-Shipping.exe'), 90000);
    fakeFile(join(g, 'TagFighter', 'Binaries', 'WinGDK', 'TagFighter-Config.exe'), 900);
    expect(findExeCandidates(g, 'Invincible VS')[0].path).toMatch(/InvincibleVS-WinGDK-Shipping\.exe$/);
  });

  it('detecta pasta só com instalador', () => {
    const g = join(TMP, 'Jogo Novo [FitGirl Repack]');
    fakeFile(join(g, 'setup.exe'), 3000);
    fakeFile(join(g, 'setup-fitgirl-01.bin'), 1);
    const c = findExeCandidates(g, 'Jogo Novo');
    expect(isInstallerOnly(c)).toBe(true);
  });
});

describe('Playnite e argumentos', () => {
  it('resolve {InstallDir}', () => {
    const g = { installDirectory: 'D:\\Jogos\\X', action: { type: 0, path: '{InstallDir}\\x.exe', arguments: '-dx12', workingDir: '{InstallDir}' } } as PlayniteGame;
    expect(resolvePlayniteAction(g)).toEqual({ exe: 'D:\\Jogos\\X\\x.exe', args: '-dx12', workDir: 'D:\\Jogos\\X' });
  });

  it('divide argumentos com aspas', () => {
    expect(splitArgs('-a "b c" d')).toEqual(['-a', 'b c', 'd']);
    expect(splitArgs(null)).toEqual([]);
  });
});
