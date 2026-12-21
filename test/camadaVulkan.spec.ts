import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AnexadorOverlay } from '../src/main/controller/anexar';
import { CamadaVulkan, manifesto } from '../src/main/controller/camadaVulkan';
import { NiwInput } from '../src/main/controller/niwInput';

const RES = join(__dirname, '..', 'resources', 'niwinput');
const TMP = join(__dirname, 'tmp', 'camadavk');

describe('camada Vulkan registrada (jogos abertos pela Steam)', () => {
  it('copia a camada, lista só os jogos permitidos e registra; com o contador desligado tira o registro', async () => {
    rmSync(TMP, { recursive: true, force: true });
    for (const d of ['Livre', 'Vac', 'Ac/EasyAntiCheat']) mkdirSync(join(TMP, 'jogos', d), { recursive: true });
    const jogos = [
      { id: 1, name: 'Livre', source: 'pasta', install_dir: join(TMP, 'jogos', 'Livre') },
      { id: 2, name: 'Com VAC', source: 'steam', steam_appid: 730, install_dir: join(TMP, 'jogos', 'Vac') },
      { id: 3, name: 'Anti-cheat', source: 'pasta', install_dir: join(TMP, 'jogos', 'Ac') },
      { id: 4, name: 'Apagado', source: 'pasta', install_dir: join(TMP, 'jogos', 'NaoExiste') },
    ];
    const s = new Map<string, unknown>();
    const db = { getSetting: <T>(k: string, d: T) => (s.has(k) ? (s.get(k) as T) : d), setSetting: (k: string, v: unknown) => { s.set(k, v); }, rawGames: () => jogos, rawGame: (id: number) => jogos.find((j) => j.id === id) } as any;
    const niw = new NiwInput(db, RES, join(TMP, 'logs'));
    const anex = new AnexadorOverlay(db, niw, RES, join(TMP, 'logs'), async (id) => id === 730, async () => '');
    const chamadas: string[] = [];
    const reg = { poe: async (v: string) => { chamadas.push(`poe ${v}`); }, tira: async (v: string) => { chamadas.push(`tira ${v}`); } };
    const c = new CamadaVulkan(db, niw, anex, RES, join(TMP, 'logs'), join(TMP, 'vulkan'), reg);
    niw.setOverlay({ fps: true, pos: 3 });
    await c.atualizar();
    expect(existsSync(join(TMP, 'vulkan', 'x64', 'niwvk.dll'))).toBe(true);
    expect(JSON.parse(readFileSync(join(TMP, 'vulkan', 'x86', 'niwvk.json'), 'utf8')).layer.library_arch).toBe('32');
    const lista = readFileSync(join(TMP, 'vulkan', 'jogos.txt'), 'utf8').split('\r\n');
    expect(lista).toContain('pos=3');
    expect(lista.filter((l) => l.startsWith('jogo='))).toEqual([`jogo=1|${join(TMP, 'jogos', 'Livre')}|0|Livre|1`]);
    expect(chamadas.filter((x) => x.startsWith('poe'))).toHaveLength(2);
    niw.setOverlay({ fps: false });
    await c.atualizar();
    expect(chamadas.filter((x) => x.startsWith('tira'))).toHaveLength(2);
  });

  it('manifesto com a arquitetura certa', () => {
    const l = JSON.parse(manifesto('x64')).layer;
    expect(l).toMatchObject({ name: 'VK_LAYER_NIW_overlay', library_arch: '64' });
    expect(l.library_path).toBe('.\\niwvk.dll');
  });
});
