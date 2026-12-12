// Metadados pela loja da Steam (APIs públicas, sem chave).
import { createWriteStream, existsSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { MetadataCandidate } from '@shared/types';
import { cleanGameName, nameSimilarity } from '../library/names';

const ASSET_BASE = 'https://shared.akamai.steamstatic.com/store_item_assets/';
const UA = { 'User-Agent': 'NiwGameLauncher/0.1 (uso pessoal)' };

export interface SteamDetails {
  appId: number;
  name: string;
  description: string | null;
  genres: string | null;
  /** Programa (utilitário, edição etc.) e não jogo: gêneros 51 a 60 da Steam. */
  isSoftware: boolean;
  developer: string | null;
  releaseDate: string | null;
  coverUrl: string | null;
  heroUrl: string | null;
  headerUrl: string | null;
}

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  return r.json();
}

export async function searchSteamStore(term: string): Promise<MetadataCandidate[]> {
  const j = await getJson(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&l=brazilian&cc=BR`);
  return (j.items ?? []).filter((it: any) => it.type === 'app').map((it: any) => ({ appId: it.id, name: it.name, image: it.tiny_image ?? null }));
}

/** Procura o jogo pelo nome e só aceita se o nome bater bem (evita capa errada). */
export async function findBestMatch(rawName: string): Promise<MetadataCandidate | null> {
  const name = cleanGameName(rawName);
  const results = await searchSteamStore(name);
  let best: MetadataCandidate | null = null;
  let bestScore = 0;
  for (const r of results) {
    const s = nameSimilarity(name, r.name);
    if (s > bestScore) { best = r; bestScore = s; }
  }
  return bestScore >= 0.72 ? best : null;
}

export async function getSteamDetails(appId: number): Promise<SteamDetails | null> {
  const input = {
    ids: [{ appid: appId }],
    context: { language: 'brazilian', country_code: 'BR' },
    data_request: { include_assets: true, include_basic_info: true, include_release: true },
  };
  let item: any = null;
  try {
    const j = await getJson(`https://api.steampowered.com/IStoreBrowseService/GetItems/v1?input_json=${encodeURIComponent(JSON.stringify(input))}`);
    item = j.response?.store_items?.[0];
  } catch { /* cai para o appdetails */ }

  let details: any = null;
  try {
    const j = await getJson(`https://store.steampowered.com/api/appdetails?appids=${appId}&l=brazilian`);
    details = j[String(appId)]?.success ? j[String(appId)].data : null;
  } catch { /* ignora */ }

  if (!item?.name && !details) return null;
  const asset = (file?: string) => {
    const fmt: string | undefined = item?.assets?.asset_url_format;
    return fmt && file ? ASSET_BASE + fmt.replace('${FILENAME}', file) : null;
  };
  const a = item?.assets ?? {};
  const release = details?.release_date?.date
    ?? (item?.release?.steam_release_date ? new Date(item.release.steam_release_date * 1000).toLocaleDateString('pt-BR') : null);
  return {
    appId,
    name: details?.name ?? item.name,
    description: details?.short_description ?? item?.basic_info?.short_description ?? null,
    genres: details?.genres?.map((g: any) => g.description).join(', ') || null,
    isSoftware: (details?.genres ?? []).some((g: any) => Number(g.id) >= 51 && Number(g.id) <= 60),
    developer: details?.developers?.join(', ') ?? item?.basic_info?.developers?.map((d: any) => d.name).join(', ') ?? null,
    releaseDate: release,
    coverUrl: asset(a.library_capsule_2x ?? a.library_capsule) ?? `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/library_600x900_2x.jpg`,
    heroUrl: asset(a.library_hero) ?? `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/library_hero.jpg`,
    headerUrl: asset(a.header) ?? details?.header_image ?? null,
  };
}

/** Baixa uma imagem para o cache local. Retorna o caminho ou null se não existir. */
export async function downloadImage(url: string, dir: string, fileName: string): Promise<string | null> {
  mkdirSync(dir, { recursive: true });
  const dest = join(dir, fileName);
  const tmp = `${dest}.part`;
  try {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30_000) });
    if (!r.ok || !r.body) return null;
    await pipeline(Readable.fromWeb(r.body as any), createWriteStream(tmp));
    if (existsSync(dest)) unlinkSync(dest);
    renameSync(tmp, dest);
    return dest;
  } catch {
    try { unlinkSync(tmp); } catch { /* nada */ }
    return null;
  }
}
