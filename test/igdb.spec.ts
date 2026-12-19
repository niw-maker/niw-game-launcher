// Tempo para zerar pela IGDB, com a API de verdade (NIWGL_REDE=1 e segredos/igdb.json, que fica fora do git).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { credenciaisEmbutidas, Igdb, variantesDoNome } from '../src/main/metadata/igdb';

const arq = join(__dirname, '..', 'segredos', 'igdb.json');
const cred = existsSync(arq) ? JSON.parse(readFileSync(arq, 'utf8')) : null;
const cache = () => { const m = new Map<string, unknown>(); return { get: <T>(k: string, p: T) => (m.has(k) ? (m.get(k) as T) : p), set: (k: string, v: unknown) => { m.set(k, v); } }; };

describe('IGDB', () => {
  it('variações do nome: GTA e números romanos', () => {
    expect(variantesDoNome('GTA 6')).toEqual(expect.arrayContaining(['Grand Theft Auto 6', 'Grand Theft Auto VI']));
    expect(variantesDoNome('Final Fantasy VII')).toContain('Final Fantasy 7');
  });

  it('sem chaves embutidas (testes), o recurso fica desligado', () => {
    expect(credenciaisEmbutidas()).toBeNull();
  });

  describe.skipIf(!process.env.NIWGL_REDE || !cred)('API real', () => {
    const igdb = new Igdb(cred, cache());
    it('acha GTA San Andreas pelo nome abreviado (e não um mod)', async () => {
      const g = await igdb.achaJogo('GTA San Andreas', null);
      expect(g?.id).toBe(732);
      const t = await igdb.tempoParaZerar('GTA San Andreas', null);
      expect(t?.completo).toBeGreaterThan(3600);
    }, 60_000);
    it('acha pelo ID da Steam (Spider-Man 2) e usa o cache na segunda vez', async () => {
      const a = await igdb.tempoParaZerar("Marvel's Spider-Man 2", 2651280);
      expect(a?.nome).toMatch(/Spider-Man 2/);
      expect(a?.normal).toBeGreaterThan(3600);
      const ini = Date.now();
      await igdb.tempoParaZerar("Marvel's Spider-Man 2", 2651280);
      expect(Date.now() - ini).toBeLessThan(50);
    }, 60_000);
    it('acha jogo sem versão de PC pelo nome curto (GTA 6 → Grand Theft Auto VI) com capa e plataformas', async () => {
      const c = await igdb.buscarCandidatos('GTA 6');
      expect(c[0].name).toBe('Grand Theft Auto VI');
      expect(c[0].plataformas).toMatch(/PS5/);
      const d = await igdb.detalhes(c[0].id);
      expect(d?.coverUrl).toMatch(/^https:\/\/images\.igdb\.com\//);
      expect(d?.developer).toMatch(/Rockstar/);
    }, 60_000);
    it('busca automática acha pelo nome da pasta ("GTA 6 Port")', async () => {
      expect((await igdb.achaJogo('GTA 6 Port', null))?.name).toBe('Grand Theft Auto VI');
    }, 60_000);
    it('acha jogo de console antigo (emulador)', async () => {
      const c = await igdb.buscarCandidatos('Shadow of the Colossus');
      expect(c.some((x) => /PS2/.test(x.plataformas ?? ''))).toBe(true);
    }, 60_000);
    it('nome inexistente não inventa jogo', async () => {
      expect(await igdb.achaJogo('Jogo Teste Niw Que Nao Existe 98765', null)).toBeNull();
    }, 60_000);
  });
});
