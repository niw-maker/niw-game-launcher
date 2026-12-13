// Vitrine da loja: listas de recomendados para a tela não ficar vazia.
// Hydra (destaque, em alta, mais baixados da semana), Steam (mais vendidos) e SteamSpy (populares, multiplayer).
import type { StoreHomeItem, StoreHomeSection } from '@shared/types';

const ASSET_BASE = 'https://shared.akamai.steamstatic.com/store_item_assets/';

async function json(url: string, init?: RequestInit): Promise<any> {
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** Capas e banners certos (as URLs novas da Steam têm hash) para uma lista de appids. */
async function steamAssets(ids: number[]): Promise<Map<number, { cover: string | null; header: string | null; name: string }>> {
  const out = new Map<number, { cover: string | null; header: string | null; name: string }>();
  for (let i = 0; i < ids.length; i += 50) {
    const input = { ids: ids.slice(i, i + 50).map((appid) => ({ appid })), context: { language: 'brazilian', country_code: 'BR' }, data_request: { include_assets: true } };
    try {
      const j = await json(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1?input_json=${encodeURIComponent(JSON.stringify(input))}`);
      for (const it of j.response?.store_items ?? []) {
        const fmt: string | undefined = it.assets?.asset_url_format;
        const a = it.assets ?? {};
        const url = (f?: string) => (fmt && f ? ASSET_BASE + fmt.replace('${FILENAME}', f) : null);
        out.set(it.appid ?? it.id, { cover: url(a.library_capsule_2x ?? a.library_capsule), header: url(a.header), name: it.name });
      }
    } catch { /* sem capas: os cartões mostram o nome */ }
  }
  return out;
}

function fromHydra(list: any[]): StoreHomeItem[] {
  return (Array.isArray(list) ? list : []).filter((g) => g.shop === 'steam').map((g) => ({
    appId: Number(g.objectId), name: String(g.title), cover: g.coverImageUrl ?? null, header: g.libraryImageUrl ?? null,
    hero: g.libraryHeroImageUrl ?? null, description: g.description ?? null, genres: g.genres ?? [],
  }));
}

/** SteamSpy: só jogos pagos (repack de jogo grátis não faz sentido), ordenados por donos estimados. */
function fromSteamSpy(obj: Record<string, any>, limit: number): { appId: number; name: string }[] {
  const owners = (s: string) => Number(String(s ?? '0').split('..')[0].replace(/[^\d]/g, '')) || 0;
  return Object.values(obj ?? {})
    .filter((g: any) => Number(g.price ?? g.initialprice ?? 0) > 0)
    .sort((a: any, b: any) => owners(b.owners) - owners(a.owners) || (b.ccu ?? 0) - (a.ccu ?? 0))
    .slice(0, limit)
    .map((g: any) => ({ appId: Number(g.appid), name: String(g.name) }));
}

async function withAssets(list: { appId: number; name: string }[]): Promise<StoreHomeItem[]> {
  const assets = await steamAssets(list.map((x) => x.appId));
  return list.map((x) => {
    const a = assets.get(x.appId);
    return { appId: x.appId, name: a?.name ?? x.name, cover: a?.cover ?? null, header: a?.header ?? `https://cdn.akamai.steamstatic.com/steam/apps/${x.appId}/header.jpg`, hero: null, description: null, genres: [] };
  });
}

let cache: { at: number; sections: StoreHomeSection[] } | null = null;

export async function loadStoreHome(hydraApi: string): Promise<StoreHomeSection[]> {
  if (cache && Date.now() - cache.at < 6 * 3600_000) return cache.sections;
  const tasks: [string, string, () => Promise<StoreHomeItem[]>][] = [
    ['destaque', 'Destaque', async () => fromHydra(await json(`${hydraApi}/catalogue/featured`))],
    ['semana', 'Mais baixados da semana', async () => fromHydra([...await json(`${hydraApi}/catalogue/weekly?take=12&skip=0`), ...await json(`${hydraApi}/catalogue/weekly?take=12&skip=12`)])],
    ['alta', 'Em alta', async () => fromHydra([...await json(`${hydraApi}/catalogue/hot?take=12&skip=0`), ...await json(`${hydraApi}/catalogue/hot?take=12&skip=12`)])],
    ['vendidos', 'Mais vendidos na Steam agora', async () => {
      const j = await json('https://store.steampowered.com/api/featuredcategories?cc=BR&l=brazilian');
      const seen = new Set<number>();
      const list = [...(j.top_sellers?.items ?? []), ...(j.specials?.items ?? [])].filter((x: any) => x.type === 0 && !seen.has(x.id) && seen.add(x.id));
      return withAssets(list.map((x: any) => ({ appId: x.id, name: x.name })));
    }],
    ['multiplayer', 'Multiplayer populares', async () => withAssets(fromSteamSpy(await json('https://steamspy.com/api.php?request=tag&tag=Multiplayer'), 24))],
    ['sempre', 'Mais populares de todos os tempos', async () => withAssets(fromSteamSpy(await json('https://steamspy.com/api.php?request=top100forever'), 24))],
  ];
  const results = await Promise.allSettled(tasks.map(([, , fn]) => fn()));
  const sections = tasks.map(([id, title], i) => ({ id, title, items: results[i].status === 'fulfilled' ? (results[i] as PromiseFulfilledResult<StoreHomeItem[]>).value : [] }))
    .filter((s) => s.items.length);
  if (sections.length) cache = { at: Date.now(), sections };
  return sections;
}
