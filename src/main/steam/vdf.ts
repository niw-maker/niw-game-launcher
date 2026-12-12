// Parser do formato VDF/ACF de texto da Valve (appmanifest, loginusers, localconfig...).

export type VdfObject = { [key: string]: string | VdfObject };

export function parseVdf(text: string): VdfObject {
  const root: VdfObject = {};
  const stack: VdfObject[] = [root];
  let i = 0;
  let pendingKey: string | null = null;
  const n = text.length;

  const readString = (): string => {
    i++; // pula a aspa de abertura
    let out = '';
    while (i < n) {
      const c = text[i];
      if (c === '\\' && i + 1 < n) {
        const nx = text[i + 1];
        out += nx === 'n' ? '\n' : nx === 't' ? '\t' : nx;
        i += 2;
        continue;
      }
      if (c === '"') { i++; break; }
      out += c;
      i++;
    }
    return out;
  };

  const readBare = (): string => {
    let out = '';
    while (i < n && !/[\s{}"]/.test(text[i])) out += text[i++];
    return out;
  };

  while (i < n) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    if (/\s/.test(c)) { i++; continue; }
    if (c === '{') {
      const obj: VdfObject = {};
      stack[stack.length - 1][pendingKey ?? ''] = obj;
      stack.push(obj);
      pendingKey = null;
      i++;
      continue;
    }
    if (c === '}') {
      if (stack.length > 1) stack.pop();
      pendingKey = null;
      i++;
      continue;
    }
    const token = c === '"' ? readString() : readBare();
    if (pendingKey === null) {
      pendingKey = token;
    } else {
      stack[stack.length - 1][pendingKey] = token;
      pendingKey = null;
    }
    // condicionais tipo [$WIN32] são ignoradas
    while (i < n && (text[i] === ' ' || text[i] === '\t')) i++;
    if (text[i] === '[') {
      while (i < n && text[i] !== ']') i++;
      i++;
    }
  }
  return root;
}

/** Busca uma chave ignorando maiúsculas/minúsculas (a Valve não é consistente). */
export function vget(obj: VdfObject | string | undefined, ...path: string[]): VdfObject | string | undefined {
  let cur: VdfObject | string | undefined = obj;
  for (const p of path) {
    if (!cur || typeof cur === 'string') return undefined;
    const low = p.toLowerCase();
    const key: string | undefined = Object.keys(cur).find((k) => k.toLowerCase() === low);
    cur = key === undefined ? undefined : cur[key];
  }
  return cur;
}

export function vstr(obj: VdfObject | string | undefined, ...path: string[]): string | undefined {
  const v = vget(obj, ...path);
  return typeof v === 'string' ? v : undefined;
}

export function vobj(obj: VdfObject | string | undefined, ...path: string[]): VdfObject | undefined {
  const v = vget(obj, ...path);
  return v && typeof v === 'object' ? v : undefined;
}

/** Serializa de volta (usado para gravar o loginusers.vdf na v0.2). */
export function stringifyVdf(obj: VdfObject, indent = 0): string {
  const tabs = '\t'.repeat(indent);
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string') out += `${tabs}"${esc(k)}"\t\t"${esc(v)}"\n`;
    else out += `${tabs}"${esc(k)}"\n${tabs}{\n${stringifyVdf(v, indent + 1)}${tabs}}\n`;
  }
  return out;
}

export const STEAMID64_BASE = 76561197960265728n;

export function steamId64ToAccountId(id64: string): string {
  return (BigInt(id64) - STEAMID64_BASE).toString();
}
