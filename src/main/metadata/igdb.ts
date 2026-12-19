// Tempo para zerar pela IGDB (base de jogos da Twitch, API oficial). O HowLongToBeat bloqueia consultas automáticas.
// A IGDB mede "jogando corrido" (hastily), "normal" (normally) e "100%" (completely), informados pelos usuários dela.
import type { TempoZerar } from '@shared/types';
import { cleanGameName, nameSimilarity } from '../library/names';

declare const __IGDB__: string;

/** Chaves embutidas na build (embaralhadas pelo electron.vite.config.ts); null se a build não tem. */
export function credenciaisEmbutidas(): { id: string; segredo: string } | null {
  const emb = typeof __IGDB__ === 'string' ? __IGDB__ : '';
  if (!emb) return null;
  const chave = 'niw-launcher-ttb';
  const t = Buffer.from(emb, 'base64').map((b, i) => b ^ chave.charCodeAt(i % chave.length));
  const [id, segredo] = Buffer.from(t).toString('utf8').split(':');
  return id && segredo ? { id, segredo } : null;
}

export interface CacheIgdb { get<T>(k: string, padrao: T): T; set(k: string, v: unknown): void }

const ROMANOS = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];

/** Jeitos de escrever o nome que os bancos de jogos usam: "GTA" → "Grand Theft Auto", "6" ↔ "VI". */
export function variantesDoNome(nome: string): string[] {
  // ports e jogos de emulador costumam vir com essas palavras no nome da pasta
  const semPort = (n: string) => n.replace(/\b(pc|fan|unofficial|native)?\s*port(ed)?\b|\b(recomp(iled)?|decomp(ilation)?|unofficial|emulated|emulator|emulador)\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const base = [nome, cleanGameName(nome), semPort(cleanGameName(nome))].map((n) => n.replace(/\bGTA\b/gi, 'Grand Theft Auto').replace(/"/g, '').trim());
  const out = new Set(base);
  for (const n of base) {
    out.add(n.replace(/\b([2-9]|1\d|20)\b/g, (m) => ROMANOS[Number(m)] ?? m));
    out.add(n.replace(/\b(XX|XI{0,3}|XIV|XV|XVI{0,3}|XIX|IX|VI{0,3}|IV|I{2,3})\b/g, (m) => String(ROMANOS.indexOf(m)) || m));
  }
  return [...out].filter(Boolean);
}

export interface DetalhesIgdb {
  igdbId: number; name: string; description: string | null; genres: string | null; developer: string | null;
  releaseDate: string | null; coverUrl: string | null; heroUrl: string | null; plataformas: string | null;
}

const img = (id: string | undefined, tam: string) => (id ? `https://images.igdb.com/igdb/image/upload/${tam}/${id}.jpg` : null);

/** Tipos da IGDB que são o jogo em si (fora: DLC, pacote, mod, episódio, temporada, atualização). */
const TIPOS_JOGO = [0, 4, 8, 9, 10, 11];
const DIA = 86400_000;

export class Igdb {
  private ultima = 0;
  constructor(private cred: { id: string; segredo: string }, private cache: CacheIgdb) {}

  /** Passe de acesso da Twitch: dura ~60 dias e é renovado sozinho quando vence. */
  private async token(forcar = false): Promise<string> {
    const t = this.cache.get<{ token: string; ate: number } | null>('igdbToken', null);
    if (t && !forcar && t.ate > Date.now() + DIA) return t.token;
    const r = await fetch(`https://id.twitch.tv/oauth2/token?client_id=${this.cred.id}&client_secret=${this.cred.segredo}&grant_type=client_credentials`, { method: 'POST', signal: AbortSignal.timeout(15_000) });
    const j: any = await r.json();
    if (!j.access_token) throw new Error(`a Twitch recusou as chaves (${j.message ?? r.status})`);
    this.cache.set('igdbToken', { token: j.access_token, ate: Date.now() + j.expires_in * 1000 });
    return j.access_token;
  }

  async consulta<T = any>(rota: string, corpo: string, tentou = false): Promise<T[]> {
    // a IGDB aceita 4 consultas por segundo
    const espera = this.ultima + 260 - Date.now();
    if (espera > 0) await new Promise((ok) => setTimeout(ok, espera));
    this.ultima = Date.now();
    const r = await fetch(`https://api.igdb.com/v4/${rota}`, {
      method: 'POST', body: corpo, signal: AbortSignal.timeout(15_000),
      headers: { 'Client-ID': this.cred.id, Authorization: `Bearer ${await this.token()}` },
    });
    if (r.status === 401 && !tentou) { await this.token(true); return this.consulta(rota, corpo, true); }
    if (!r.ok) throw new Error(`IGDB respondeu HTTP ${r.status}`);
    return r.json();
  }

  /** Acha o jogo na IGDB: pelo ID da Steam; senão pelo nome (sem mods/DLCs, nome mais parecido e mais conhecido). */
  async achaJogo(nome: string, steamAppId: number | null): Promise<{ id: number; name: string; url?: string; version_parent?: number } | null> {
    const campos = 'fields id, name, url, game_type, version_parent, total_rating_count;';
    if (steamAppId) {
      const ext = await this.consulta<{ game: number }>('external_games', `fields game; where external_game_source = 1 & uid = "${steamAppId}"; limit 1;`);
      if (ext[0]?.game) {
        const g = await this.consulta('games', `${campos} where id = ${ext[0].game};`);
        if (g[0]) return g[0];
      }
    }
    const buscas = variantesDoNome(nome);
    let melhor: any = null, melhorNota = 0;
    for (const q of buscas) {
      const achados = await this.consulta('games', `search "${q}"; ${campos} where game_type = (${TIPOS_JOGO.join(',')}); limit 10;`);
      for (const g of achados) {
        const parecido = Math.max(nameSimilarity(q, g.name), nameSimilarity(nome, g.name));
        if (parecido < 0.55) continue;
        const nota = parecido + Math.min(0.3, Math.log10(1 + (g.total_rating_count ?? 0)) / 12);
        if (nota > melhorNota) { melhor = g; melhorNota = nota; }
      }
    }
    return melhor;
  }

  /** Candidatos para "Corrigir capa e dados": jogos de qualquer plataforma (console, ports, emulador). */
  async buscarCandidatos(termo: string): Promise<{ id: number; name: string; image: string | null; plataformas: string | null; ano: number | null }[]> {
    const vistos = new Map<number, any>();
    for (const q of variantesDoNome(termo).slice(0, 5)) {
      const r = await this.consulta('games', `search "${q}"; fields id, name, cover.image_id, platforms.abbreviation, first_release_date, total_rating_count; where game_type = (${TIPOS_JOGO.join(',')}); limit 10;`);
      for (const g of r) if (!vistos.has(g.id)) vistos.set(g.id, g);
    }
    return [...vistos.values()]
      .sort((a, b) => Math.max(...variantesDoNome(termo).map((q) => nameSimilarity(q, b.name))) - Math.max(...variantesDoNome(termo).map((q) => nameSimilarity(q, a.name))) || (b.total_rating_count ?? 0) - (a.total_rating_count ?? 0))
      .slice(0, 10)
      .map((g) => ({
        id: g.id, name: g.name, image: img(g.cover?.image_id, 't_cover_small'),
        plataformas: (g.platforms ?? []).map((p: any) => p.abbreviation).filter(Boolean).slice(0, 5).join(', ') || null,
        ano: g.first_release_date ? new Date(g.first_release_date * 1000).getFullYear() : null,
      }));
  }

  /** Capa, arte de fundo, descrição, gêneros, desenvolvedora e data de um jogo da IGDB. */
  async detalhes(igdbId: number): Promise<DetalhesIgdb | null> {
    const [g] = await this.consulta('games', `fields name, summary, genres.name, involved_companies.company.name, involved_companies.developer, first_release_date, cover.image_id, artworks.image_id, screenshots.image_id, platforms.abbreviation; where id = ${igdbId};`);
    if (!g) return null;
    const dev = (g.involved_companies ?? []).filter((c: any) => c.developer).map((c: any) => c.company?.name).filter(Boolean);
    return {
      igdbId, name: g.name, description: g.summary ?? null,
      genres: (g.genres ?? []).map((x: any) => x.name).join(', ') || null,
      developer: dev.join(', ') || null,
      releaseDate: g.first_release_date ? new Date(g.first_release_date * 1000).toLocaleDateString('pt-BR') : null,
      coverUrl: img(g.cover?.image_id, 't_cover_big_2x'),
      heroUrl: img(g.artworks?.[0]?.image_id ?? g.screenshots?.[0]?.image_id, 't_1080p'),
      plataformas: (g.platforms ?? []).map((p: any) => p.abbreviation).filter(Boolean).join(', ') || null,
    };
  }

  /** Tempo para zerar, com cache (14 dias quando acha; 7 quando não tem). */
  async tempoParaZerar(nome: string, steamAppId: number | null): Promise<TempoZerar | null> {
    const k = `ttb2:${steamAppId ?? nome.toLowerCase()}`; // ttb2: com o filtro de tempos impossíveis
    const c = this.cache.get<{ quando: number; dados: TempoZerar | null } | null>(k, null);
    if (c && Date.now() - c.quando < (c.dados ? 14 : 7) * DIA) return c.dados;
    const g = await this.achaJogo(nome, steamAppId);
    let dados: TempoZerar | null = null;
    if (g) {
      const ids = [g.id, ...(g.version_parent ? [g.version_parent] : [])];
      const t = await this.consulta('game_time_to_beats', `fields game_id, hastily, normally, completely, count; where game_id = (${ids.join(',')});`);
      // a edição (Deluxe, Ultimate…) sem tempo usa o do jogo principal
      const tt = t.find((x) => x.game_id === g.id) ?? t.find((x) => x.game_id === g.version_parent);
      // usuários mandam tempos de brincadeira (ex.: GTA VI com "normal" de 3.678 h): descarta o impossível
      const h = (s?: number) => (s && s > 0 && s <= 300 * 3600 ? s : null);
      let [correndo, normal, completo] = [h(tt?.hastily), h(tt?.normally), h(tt?.completely)];
      if (completo && correndo && correndo > completo) correndo = null;
      if (completo && normal && normal > completo * 1.5) normal = null;
      if (normal && correndo && correndo > normal * 1.5) correndo = null;
      dados = { igdbId: g.id, nome: g.name, url: g.url ?? null, correndo, normal, completo, jogadores: tt?.count ?? 0 };
      if (!dados.correndo && !dados.normal && !dados.completo) dados = { ...dados, jogadores: 0 };
    }
    this.cache.set(k, { quando: Date.now(), dados });
    return dados;
  }
}
