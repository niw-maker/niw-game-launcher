// Leitura e escrita de valores do registro (HKCU) pelo reg.exe, com cópia e restauração.
import { execFileSync } from 'node:child_process';

export type RegType = 'REG_SZ' | 'REG_DWORD' | 'REG_EXPAND_SZ';

export interface RegValue {
  type: RegType;
  data: string; // REG_DWORD guardado em decimal
}

/** Valores que a troca de conta mexe e que voltam ao que eram depois. */
export const STEAM_SNAPSHOT: { key: string; name: string }[] = [
  { key: 'HKCU\\Software\\Valve\\Steam', name: 'AutoLoginUser' },
  { key: 'HKCU\\Software\\Valve\\Steam', name: 'RememberPassword' },
  { key: 'HKCU\\Software\\Valve\\Steam', name: 'SteamExe' },
  { key: 'HKCU\\Software\\Valve\\Steam', name: 'SteamPath' },
  { key: 'HKCU\\Software\\Valve\\Steam', name: 'LastGameNameUsed' },
  { key: 'HKCU\\Software\\Valve\\Steam', name: 'SourceModInstallPath' },
  { key: 'HKCU\\Software\\Classes\\steam\\Shell\\Open\\Command', name: '' },
  { key: 'HKCU\\Software\\Classes\\steamlink\\Shell\\Open\\Command', name: '' },
  // a Steam pode se registrar para abrir com o Windows ao rodar de outra pasta
  { key: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run', name: 'Steam' },
];

export interface RegSnapshotEntry {
  key: string;
  name: string;
  value: RegValue | null; // null = não existia
}

function reg(args: string[]): string {
  return execFileSync('reg', args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

export function regGet(key: string, name: string): RegValue | null {
  try {
    const out = reg(name ? ['query', key, '/v', name] : ['query', key, '/ve']);
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^\s{4}(.*?)\s{4}(REG_\w+)\s{4}?(.*)$/);
      if (!m) continue;
      const vname = m[1] === '(Padrão)' || m[1] === '(Default)' ? '' : m[1];
      if (vname.toLowerCase() !== name.toLowerCase() && !(name === '' && /^\(.*\)$/.test(m[1]))) continue;
      const type = m[2] as RegType;
      const raw = (m[3] ?? '').trim();
      // valor padrão vazio aparece como "(valor não definido)" / "(value not set)"
      if (name === '' && /^\(.*\)$/.test(raw) && type === 'REG_SZ') return null;
      return { type, data: type === 'REG_DWORD' ? String(parseInt(raw, 16)) : raw };
    }
    return null;
  } catch {
    return null;
  }
}

export function regSet(key: string, name: string, value: RegValue) {
  const args = ['add', key, ...(name ? ['/v', name] : ['/ve']), '/t', value.type, '/d', value.data, '/f'];
  reg(args);
}

export function regDelete(key: string, name: string) {
  try { reg(['delete', key, ...(name ? ['/v', name] : ['/ve']), '/f']); } catch { /* já não existia */ }
}

export function regDeleteKey(key: string) {
  try { reg(['delete', key, '/f']); } catch { /* já não existia */ }
}

export function takeSnapshot(items = STEAM_SNAPSHOT): RegSnapshotEntry[] {
  return items.map((i) => ({ ...i, value: regGet(i.key, i.name) }));
}

export function restoreSnapshot(snap: RegSnapshotEntry[]) {
  for (const e of snap) {
    if (e.value) regSet(e.key, e.name, e.value);
    else regDelete(e.key, e.name);
  }
}
