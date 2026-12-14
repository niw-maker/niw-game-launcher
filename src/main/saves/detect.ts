// Detector de save: depois de uma sessão, olha quais arquivos o jogo mudou (AppData, Documentos, LocalLow,
// pastas dos emuladores de Steam e a própria pasta do jogo) e sugere a pasta do save.
// Serve para repacks que não salvam no caminho oficial (o manifesto do Ludusavi não acha esses saves).
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { SaveSugestao } from '@shared/types';
import { normalizeName } from '../library/names';

/** Pastas que mudam sozinhas o tempo todo e nunca são save. */
const IGNORAR_PASTA = /^(temp|tmp|cache|caches|code cache|gpucache|shadercache|shader ?cache|d3dscache|dxcache|glcache|nvidia|nvidia corporation|amd|intel|microsoft|windows|packages|google|mozilla|bravesoftware|opera software|discord|spotify|slack|electron|crashdumps|crashes|crashreports?|logs?|webcache|inetcache|history|cookies|npm-cache|pip|node_modules|\.git|jetbrains|code|epic games|epicgameslauncher|hydralauncher|niwgamelauncher|playnite|ludusavi|unrealengine|squirreltemp|connecteddevicesplatform|comms|d3d12|dbg|claude|anthropic|programs|onedrive|obs-studio|medal|overwolf|vivaldi|chromium|edge|msedge|whatsapp|telegram desktop)$/i;
/** Arquivos que mudam sem ser save. */
const IGNORAR_ARQ = /\.(log|tmp|dmp|etl|pf|lock|pid|bak~|crash|mdmp|lnk|ini~|exe|dll|sys|msi)$|^(output_log\.txt|player(-prev)?\.log|launcher_log.*|crash.*|.*\.log\.\d+)$/i;
const ARQ_SAVE = /\.(sav|save|savegame|sl2|ess|fos|rsg|profile|dat|bin|json|xml|es3|slot\d*)$/i;
const PASTA_SAVE = /^(saves?|savegames?|save ?data|save ?files?|saved|savedgames|profiles?|userdata|remote|gamesaves?|storage|slots?)$/i;

export interface DetectarOpcoes {
  raizes: string[];
  /** pasta do jogo (também é olhada: alguns repacks salvam dentro dela) */
  pastaJogo: string | null;
  /** nomes normalizados do jogo (sem espaços), para dar preferência às pastas com o nome dele */
  nomes: Set<string>;
  desde: number;
  ate: number;
  /** limite de arquivos olhados, para não travar em pastas gigantes */
  limite?: number;
}

// mesma normalização dos nomes do jogo (nomesDoJogo): sem acentos, sem artigos, sem espaços
const chave = (s: string) => normalizeName(s).replace(/ /g, '');

/** Arquivos alterados entre `desde` e `ate`, agrupados por pasta, com uma nota de "cara de save". */
export async function detectarSave(o: DetectarOpcoes): Promise<SaveSugestao[]> {
  const limite = o.limite ?? 300_000;
  const ini = o.desde - 60_000, fim = o.ate + 5 * 60_000; // folga: alguns jogos salvam ao fechar
  let vistos = 0;
  const porPasta = new Map<string, { arquivos: string[]; ultima: number }>();
  const anda = async (p: string, prof: number): Promise<void> => {
    if (prof > 10 || vistos > limite) return;
    let ents;
    try { ents = await readdir(p, { withFileTypes: true }); } catch { return; }
    // leitura em paralelo: as datas dos arquivos da pasta juntas e as subpastas ao mesmo tempo
    vistos += ents.length;
    const subpastas = ents.filter((e) => e.isDirectory() && !e.isSymbolicLink() && !IGNORAR_PASTA.test(e.name));
    const arquivos = ents.filter((e) => e.isFile() && !IGNORAR_ARQ.test(e.name));
    const tempos = await Promise.all(arquivos.map((e) => stat(join(p, e.name)).then((x) => x.mtimeMs, () => 0)));
    arquivos.forEach((e, i) => {
      if (tempos[i] < ini || tempos[i] > fim) return;
      const g = porPasta.get(p) ?? { arquivos: [], ultima: 0 };
      g.arquivos.push(e.name); g.ultima = Math.max(g.ultima, tempos[i]);
      porPasta.set(p, g);
    });
    await Promise.all(subpastas.map((e) => anda(join(p, e.name), prof + 1)));
  };
  await Promise.all([...o.raizes, ...(o.pastaJogo ? [o.pastaJogo] : [])].map((r) => anda(r, 0)));

  const sugestoes: SaveSugestao[] = [];
  for (const [pasta, g] of porPasta) {
    const partes = pasta.split(/[\\/]/).map(chave);
    let nota = 0;
    if (partes.some((x) => o.nomes.has(x))) nota += 5;
    if (pasta.split(/[\\/]/).some((x) => PASTA_SAVE.test(x))) nota += 4;
    if (g.arquivos.some((a) => /\.(sav|save|savegame|sl2|es3)$/i.test(a))) nota += 4;
    else if (g.arquivos.some((a) => ARQ_SAVE.test(a))) nota += 1;
    if (/goldberg|gse saves|onlinefix|codex|empress|rune|tenoke|skidrow|rld!|smartsteamemu|creamapi/i.test(pasta)) nota += 3;
    if (o.pastaJogo && pasta.toLowerCase().startsWith(o.pastaJogo.toLowerCase())) nota -= 1; // a pasta do jogo muda por outros motivos (shaders, configs)
    // só configuração (Game.ini, settings.json…): quase nunca é o save
    if (g.arquivos.every((a) => /\.(ini|cfg|txt|json|xml|ya?ml)$/i.test(a)) && !g.arquivos.some((a) => /sav|slot|progress/i.test(a))) nota -= 8;
    sugestoes.push({ pasta: pastaDoSave(pasta), arquivos: g.arquivos.slice(0, 5), total: g.arquivos.length, nota, alterado: g.ultima });
  }
  // junta as que viraram a mesma pasta e ordena pela nota
  const junto = new Map<string, SaveSugestao>();
  for (const s of sugestoes) {
    const k = s.pasta.toLowerCase();
    const j = junto.get(k);
    if (!j) junto.set(k, s);
    else { j.total += s.total; j.nota = Math.max(j.nota, s.nota); j.alterado = Math.max(j.alterado, s.alterado); j.arquivos = [...new Set([...j.arquivos, ...s.arquivos])].slice(0, 5); }
  }
  return [...junto.values()].filter((s) => s.nota >= 2).sort((a, b) => b.nota - a.nota || b.alterado - a.alterado).slice(0, 6);
}

/** Se a pasta alterada é uma subpasta de save (ex.: ...\Saved\SaveGames\Slot1), sugere a pasta de save inteira. */
function pastaDoSave(p: string): string {
  let atual = p;
  for (let i = 0; i < 3; i++) {
    const pai = dirname(atual);
    if (PASTA_SAVE.test(basename(pai))) atual = pai; else break;
  }
  return atual;
}
