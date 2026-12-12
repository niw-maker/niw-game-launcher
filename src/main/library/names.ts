// Limpeza de nomes de pastas de repacks e comparação de nomes.

const RELEASE_TAGS = [
  'fitgirl', 'dodi', 'repack', 'repacks', 'elamigos', 'kaoskrew', 'insaneramzes', 'ofme', 'gog', 'goldberg',
  'codex', 'cpy', 'skidrow', 'plaza', 'empress', 'rune', 'tenoke', 'flt', 'razor1911', 'rzr', 'hoodlum',
  'reloaded', 'prophet', 'darksiders', 'tinyiso', 'chronos', 'p2p', 'steamrip', 'anadius', 'xatab',
  'mechanics', 'decepticon', 'portable', 'multi\\d*', 'digital deluxe edition', 'deluxe edition',
  'build \\d+', 'early access', 'online fix', 'onlinefix',
];

export function cleanGameName(raw: string): string {
  let s = raw;
  s = s.replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, ' '); // [DODI Repack], (2020), {...}
  s = s.replace(/-[A-Za-z0-9]+$/, ' '); // "-InsaneRamZes", "-OFME" no fim
  s = s.replace(/\bv\.?\s?\d+(\.\d+)*[a-z]?\b/gi, ' '); // v1.2.3, v.2.31
  s = s.replace(/\bbuild[ .]?\d+\b/gi, ' ');
  s = s.replace(/[._]+/g, ' ');
  s = s.replace(/\b\d+( \d+){2,}\b/g, ' '); // números de versão soltos
  for (const tag of RELEASE_TAGS) s = s.replace(new RegExp(`\\b${tag}\\b`, 'gi'), ' ');
  s = s.replace(/\s+-\s*$/, '');
  s = s.replace(/\s+/g, ' ').trim();
  return s || raw.trim();
}

export function normalizeName(s: string): string {
  return s
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’:™®©]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Similaridade 0..1 por bigramas de caracteres (coeficiente de Dice). */
export function nameSimilarity(a: string, b: string): number {
  const x = normalizeName(a).replace(/ /g, '');
  const y = normalizeName(b).replace(/ /g, '');
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  const grams = (s: string) => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };
  const gx = grams(x);
  const gy = grams(y);
  let inter = 0;
  for (const [g, c] of gx) inter += Math.min(c, gy.get(g) ?? 0);
  return (2 * inter) / (x.length - 1 + (y.length - 1));
}
