// Real-Debrid e TorBox: o serviço baixa o torrent/link do site nos servidores dele e devolve links diretos.
// Mesmo uso do Hydra: o usuário cola o token da conta (Real-Debrid: real-debrid.com/apitoken; TorBox: torbox.app/settings).

export type DebridId = 'realdebrid' | 'torbox';

export interface DebridAccount { ok: boolean; user?: string; premium?: boolean; expires?: string | null; error?: string }

const RD = 'https://api.real-debrid.com/rest/1.0';
const TB = 'https://api.torbox.app/v1/api';
const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

async function call(url: string, token: string, init: RequestInit = {}): Promise<any> {
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let j: any = null;
  try { j = text ? JSON.parse(text) : null; } catch { /* resposta sem JSON */ }
  if (!r.ok || j?.success === false) {
    const msg = j?.error ?? j?.detail ?? j?.message ?? `HTTP ${r.status}`;
    throw new Error(r.status === 401 || /bad_token|auth/i.test(String(msg)) ? 'token inválido ou expirado' : String(msg));
  }
  return j;
}

const form = (o: Record<string, string>) => ({ method: 'POST', body: new URLSearchParams(o) });

export async function checkAccount(service: DebridId, token: string): Promise<DebridAccount> {
  try {
    if (service === 'realdebrid') {
      const u = await call(`${RD}/user`, token);
      return { ok: true, user: u.username, premium: u.type === 'premium', expires: u.expiration ?? null };
    }
    const u = (await call(`${TB}/user/me`, token)).data;
    return { ok: true, user: u.email, premium: Number(u.plan ?? 0) > 0, expires: u.premium_expires_at ?? null };
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e) };
  }
}

/**
 * Transforma um magnet ou link de site (1fichier, gofile...) em links diretos.
 * `onStatus` recebe mensagens como "Real-Debrid baixando o torrent: 40%".
 */
export async function resolveWithDebrid(service: DebridId, token: string, uri: string, onStatus: (s: string) => void, signal?: AbortSignal): Promise<string[]> {
  const isMagnet = /^magnet:/i.test(uri);
  if (service === 'realdebrid') {
    if (!isMagnet) return [(await call(`${RD}/unrestrict/link`, token, form({ link: uri }))).download];
    const { id } = await call(`${RD}/torrents/addMagnet`, token, form({ magnet: uri }));
    for (;;) {
      if (signal?.aborted) throw new Error('cancelado');
      const info = await call(`${RD}/torrents/info/${id}`, token);
      if (info.status === 'waiting_files_selection') await call(`${RD}/torrents/selectFiles/${id}`, token, form({ files: 'all' }));
      else if (info.status === 'downloaded') {
        const links: string[] = [];
        for (const l of info.links ?? []) links.push((await call(`${RD}/unrestrict/link`, token, form({ link: l }))).download);
        return links;
      } else if (/error|dead|virus|magnet_error/.test(info.status)) throw new Error(`Real-Debrid: ${info.status}`);
      else onStatus(`Real-Debrid baixando o torrent: ${Math.round(info.progress ?? 0)}%`);
      await wait(5000);
    }
  }
  // TorBox: pede o resultado como um .zip só (zip_link), mais fácil de baixar e descompactar
  if (isMagnet) {
    const fd = new FormData();
    fd.append('magnet', uri);
    const created = (await call(`${TB}/torrents/createtorrent`, token, { method: 'POST', body: fd })).data;
    const tid = created.torrent_id ?? created.id;
    for (;;) {
      if (signal?.aborted) throw new Error('cancelado');
      const t = (await call(`${TB}/torrents/mylist?id=${tid}&bypass_cache=true`, token)).data;
      if (t?.download_finished || t?.download_present) {
        const r = await call(`${TB}/torrents/requestdl?token=${encodeURIComponent(token)}&torrent_id=${tid}&zip_link=true`, token);
        return [r.data];
      }
      onStatus(`TorBox baixando o torrent: ${Math.round((t?.progress ?? 0) * 100)}%`);
      await wait(5000);
    }
  }
  const fd = new FormData();
  fd.append('link', uri);
  const w = (await call(`${TB}/webdl/createwebdownload`, token, { method: 'POST', body: fd })).data;
  const wid = w.webdownload_id ?? w.id;
  for (;;) {
    if (signal?.aborted) throw new Error('cancelado');
    const t = (await call(`${TB}/webdl/mylist?id=${wid}&bypass_cache=true`, token)).data;
    if (t?.download_finished || t?.download_present) {
      return [(await call(`${TB}/webdl/requestdl?token=${encodeURIComponent(token)}&web_id=${wid}&zip_link=true`, token)).data];
    }
    onStatus(`TorBox baixando do site: ${Math.round((t?.progress ?? 0) * 100)}%`);
    await wait(5000);
  }
}
