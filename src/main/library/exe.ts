// Escolhe o executável principal de uma pasta de jogo.
import { readdirSync, statSync, type Dirent } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { nameSimilarity } from './names';

const BAD_EXE = [
  /^unins/i, /crash/i, /redist/i, /vc_?redist/i, /dxsetup/i, /dxwebsetup/i, /directx/i, /dotnet/i,
  /physx/i, /oalinst/i, /prereq/i, /easyanticheat/i, /^eac/i, /battleye/i, /^be(service|launcher)/i,
  /report/i, /helper/i, /^quicksfv/i, /^7z/i, /^winrar/i, /^unrar/i, /^uninstall/i, /cefprocess/i, /subprocess/i,
  /^vulkan/i, /^touchup/i, /^cleanup/i, /server\.exe$/i, /^steamcmd/i, /^openvr/i, /^ffmpeg/i, /^python/i,
  /^node\.exe$/i, /^java/i, /^crs-/i, /^language/i, /^verify/i, /^compiler/i, /^dxcpl/i, /^dowser/i,
];
const BAD_DIRS = /(^|[\\/])(_commonredist|commonredist|redist|redistributables|directx|dotnet|vcredist|support|__installer|installers?|_redist|prerequisites|easyanticheat|battleye|thirdparty|crack|_crack|update|dlc)([\\/]|$)/i;
const INSTALLER = /^(setup|install|installer)(_?x64)?\.exe$/i;

export interface ExeCandidate {
  path: string;
  size: number;
  score: number;
}

function walk(dir: string, depth: number, out: { path: string; size: number }[], root: string) {
  if (depth < 0 || out.length > 400) return;
  let entries: Dirent[] = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (BAD_DIRS.test(relative(root, full))) continue;
      walk(full, depth - 1, out, root);
    } else if (e.isFile() && /\.exe$/i.test(e.name)) {
      try { out.push({ path: full, size: statSync(full).size }); } catch { /* sem acesso */ }
    }
  }
}

export function scoreExe(exePath: string, size: number, gameFolder: string, gameName: string): number {
  const name = basename(exePath);
  if (BAD_EXE.some((r) => r.test(name))) return -1000;
  let score = 0;
  const stem = name.replace(/\.exe$/i, '').replace(/-(win64|wingdk|win32)-shipping$/i, '');
  score += nameSimilarity(stem, gameName) * 60;
  score += nameSimilarity(stem, basename(gameFolder)) * 20;
  score += Math.min(30, Math.log2(Math.max(1, size / 1024 / 1024)) * 4); // maior pesa mais
  if (/shipping/i.test(name)) score += 8;
  if (/launcher/i.test(name)) score -= 6;
  if (/(config|settings|setup|editor|benchmark|dedicated)/i.test(name)) score -= 25;
  if (INSTALLER.test(name)) score -= 80;
  const depth = relative(gameFolder, dirname(exePath)).split(sep).filter(Boolean).length;
  score -= depth * 2;
  if (size < 200 * 1024) score -= 15; // executáveis minúsculos costumam ser stubs
  return score;
}

export function findExeCandidates(gameFolder: string, gameName: string): ExeCandidate[] {
  const found: { path: string; size: number }[] = [];
  walk(gameFolder, 6, found, gameFolder);
  return found
    .map((f) => ({ ...f, score: scoreExe(f.path, f.size, gameFolder, gameName) }))
    .filter((c) => c.score > -500)
    .sort((a, b) => b.score - a.score);
}

/** A pasta só tem instalador (repack ainda não instalado)? */
export function isInstallerOnly(candidates: ExeCandidate[]): boolean {
  return candidates.length > 0 && candidates.every((c) => /(^|[^a-z])(setup|install)/i.test(basename(c.path)));
}
