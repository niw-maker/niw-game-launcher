// Mapa oficial de controle de um jogo (o arquivo que a Steam baixaria para o Steam Input dele).
// Com ele, o Niw Input responde no lugar da Steam aos jogos que usam o sistema de ações (ex.: BLEACH).
// Fontes públicas, sem chave: api.steamcmd.net (dados do app) e ISteamRemoteStorage/GetPublishedFileDetails.
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const UA = { 'User-Agent': 'NiwGameLauncher' };
const PREFERENCIA = ['controller_ps5', 'controller_ps4', 'controller_xboxone', 'controller_xbox360', 'controller_generic', 'controller_steamcontroller_gordon'];

/** ID real do jogo na Steam: online-fix (RealAppId), steam_appid.txt, Goldberg, ou o da biblioteca. */
export function appIdReal(exe: string, daBiblioteca: number | null): number | null {
  const pastas: string[] = [];
  let d = dirname(exe);
  for (let i = 0; i < 4; i++) { pastas.push(d); const p = dirname(d); if (p === d) break; d = p; }
  const le = (f: string) => { try { return readFileSync(f, 'utf8'); } catch { return null; } };
  for (const p of pastas) {
    const of = le(join(p, 'OnlineFix.ini'));
    const m = of?.match(/^\s*RealAppId\s*=\s*(\d+)/im);
    if (m) return Number(m[1]);
  }
  for (const p of pastas) {
    for (const f of [join(p, 'steam_appid.txt'), join(p, 'steam_settings', 'steam_appid.txt')]) {
      const t = le(f)?.trim();
      if (t && /^\d+$/.test(t) && t !== '480') return Number(t);
    }
    const cc = le(join(p, 'ColdClientLoader.ini'))?.match(/^\s*AppId\s*=\s*(\d+)/im);
    if (cc && cc[1] !== '480') return Number(cc[1]);
  }
  return daBiblioteca && daBiblioteca !== 480 ? daBiblioteca : null;
}

export interface MapaInfo { appId: number; arquivo: string | null; tipo: string | null; motivo?: string }

/** Garante o mapa oficial no disco (cache de 7 dias). Devolve o caminho ou null se o jogo não usa o sistema de ações. */
export async function mapaOficial(appId: number, pasta: string, timeoutMs = 8000): Promise<MapaInfo> {
  mkdirSync(pasta, { recursive: true });
  const cacheInfo = join(pasta, `${appId}.json`);
  let detalhes: Record<string, { controller_type: string }> | null = null;
  const fresco = existsSync(cacheInfo) && Date.now() - statSync(cacheInfo).mtimeMs < 7 * 86400_000;
  try {
    if (fresco) detalhes = JSON.parse(readFileSync(cacheInfo, 'utf8'));
    else {
      const j = await (await fetch(`https://api.steamcmd.net/v1/info/${appId}`, { headers: UA, signal: AbortSignal.timeout(timeoutMs) })).json() as any;
      const app = j?.data?.[String(appId)];
      detalhes = app?.config?.steamcontrollerconfigdetails ?? {};
      writeFileSync(cacheInfo, JSON.stringify(detalhes));
    }
  } catch {
    if (existsSync(cacheInfo)) detalhes = JSON.parse(readFileSync(cacheInfo, 'utf8'));
  }
  // sem internet e sem cache: usa um mapa já baixado antes, se houver
  const jaBaixado = () => {
    const f = readdirSync(pasta).filter((n) => n.startsWith(`${appId}_`) && n.endsWith('.vdf'))
      .sort((a, b) => PREFERENCIA.findIndex((t) => a.includes(t)) - PREFERENCIA.findIndex((t) => b.includes(t)))[0];
    return f ? join(pasta, f) : null;
  };
  if (!detalhes) { const f = jaBaixado(); return { appId, arquivo: f, tipo: null, motivo: f ? undefined : 'sem internet para baixar o mapa' }; }
  const ids = Object.entries(detalhes).sort(([, a], [, b]) => {
    const ia = PREFERENCIA.indexOf(a.controller_type), ib = PREFERENCIA.indexOf(b.controller_type);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  if (!ids.length) return { appId, arquivo: null, tipo: null, motivo: 'o jogo não usa o sistema de ações da Steam' };
  const [id, info] = ids[0];
  const arquivo = join(pasta, `${appId}_${info.controller_type}_${id}.vdf`);
  if (existsSync(arquivo)) return { appId, arquivo, tipo: info.controller_type };
  try {
    const r = await (await fetch('https://api.steampowered.com/ISteamRemoteStorage/GetPublishedFileDetails/v1/', {
      method: 'POST', headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `itemcount=1&publishedfileids[0]=${id}`, signal: AbortSignal.timeout(timeoutMs),
    })).json() as any;
    const url = r?.response?.publishedfiledetails?.[0]?.file_url;
    if (!url) throw new Error('sem endereço');
    const txt = await (await fetch(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) })).text();
    if (!txt.includes('controller_mappings')) throw new Error('arquivo inesperado');
    writeFileSync(arquivo, txt);
    return { appId, arquivo, tipo: info.controller_type };
  } catch (e: any) {
    const f = jaBaixado();
    return { appId, arquivo: f, tipo: null, motivo: f ? undefined : `não consegui baixar o mapa (${e?.message ?? e})` };
  }
}
