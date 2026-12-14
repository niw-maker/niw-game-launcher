import { describe, expect, it } from 'vitest';
import { parseVdf, stringifyVdf, steamId64ToAccountId, vstr } from '../src/main/steam/vdf';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listSteamApps, parseAppManifest, parseLocalConfigPlaytime } from '../src/main/steam/steamLibrary';

const ACF = `"AppState"
{
	"appid"		"2215430"
	"Universe"		"1"
	"name"		"Ghost of Tsushima DIRECTOR'S CUT"
	"installdir"		"Ghost of Tsushima"
	"LastOwner"		"76561198722646538"
	"InstalledDepots"
	{
		"2215431"
		{
			"manifest"		"123"
		}
	}
}`;

describe('VDF', () => {
  it('lê appmanifest com LastOwner', () => {
    const app = parseAppManifest(ACF, 'H:\\SteamLibrary');
    expect(app).toEqual({ appId: 2215430, name: "Ghost of Tsushima DIRECTOR'S CUT", installDir: 'Ghost of Tsushima', libraryPath: 'H:\\SteamLibrary', lastOwner: '76561198722646538' });
  });

  it('manifesto sem a pasta do jogo não conta como instalado', () => {
    const base = mkdtempSync(join(tmpdir(), 'niwsteam-'));
    try {
      mkdirSync(join(base, 'steamapps', 'common', 'Ghost of Tsushima'), { recursive: true });
      writeFileSync(join(base, 'steamapps', 'appmanifest_2215430.acf'), ACF);
      writeFileSync(join(base, 'steamapps', 'appmanifest_268910.acf'), ACF.replace('2215430', '268910').replace(/Ghost of Tsushima/g, 'Cuphead'));
      expect(listSteamApps(base).map((a) => a.appId)).toEqual([2215430]);
    } finally { rmSync(base, { recursive: true, force: true }); }
  });

  it('LastOwner 0 vira null', () => {
    expect(parseAppManifest(ACF.replace('76561198722646538', '0'), 'X')?.lastOwner).toBeNull();
  });

  it('trata escapes, comentários e chaves sem diferenciar maiúsculas', () => {
    const v = parseVdf('// comentário\n"a" { "Path" "C:\\\\Program Files\\\\Steam" "q" "diz \\"oi\\"" }');
    expect(vstr(v, 'A', 'path')).toBe('C:\\Program Files\\Steam');
    expect(vstr(v, 'a', 'q')).toBe('diz "oi"');
  });

  it('ida e volta com stringify', () => {
    const v = parseVdf(ACF);
    expect(parseVdf(stringifyVdf(v))).toEqual(v);
  });

  it('converte SteamID64 em id de conta', () => {
    expect(steamId64ToAccountId('76561198838393689')).toBe('878127961');
  });

  it('lê horas do localconfig', () => {
    const txt = `"UserLocalConfigStore" { "Software" { "Valve" { "Steam" { "apps" {
      "10" { "Playtime" "125" "LastPlayed" "1700000000" }
      "20" { "cloud" { "x" "1" } }
    } } } } }`;
    expect(parseLocalConfigPlaytime(txt)).toEqual([{ appId: 10, minutes: 125, lastPlayed: 1700000000000 }]);
  });
});
