// Pacote de save: um .zip com os arquivos, as chaves do registro exportadas e um meta.json.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import yazl from 'yazl';
import yauzl from 'yauzl';
import type { SaveFile } from './locate';

export interface SaveMeta {
  version: 1;
  game: string;
  createdAt: number;
  fingerprint: string;
  files: { path: string; zip: string; size: number; mtimeMs: number }[];
  registry: { key: string; zip: string }[];
}

export function zipPathFor(file: string): string {
  return 'arquivos/' + file.replace(/^([a-zA-Z]):/, '$1').replace(/\\/g, '/');
}

/** Exporta uma chave do registro para texto (.reg); null se ela não existe. */
export function exportRegistry(key: string): string | null {
  const tmp = join(tmpdir(), `niwgl-reg-${process.pid}-${Date.now()}.reg`);
  try {
    execFileSync('reg', ['export', key, tmp, '/y'], { windowsHide: true, stdio: 'ignore' });
    return readFileSync(tmp, 'utf16le');
  } catch {
    return null;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Impressão digital barata do save atual: muda quando qualquer arquivo ou chave muda. */
export function fingerprint(files: SaveFile[], registryTexts: (string | null)[]): string {
  const h = createHash('sha1');
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) h.update(`${f.path.toLowerCase()}|${f.size}|${f.mtimeMs}\n`);
  for (const r of registryTexts) h.update(r ?? '-');
  return h.digest('hex');
}

export async function createSaveZip(dest: string, game: string, files: SaveFile[], registry: { key: string; text: string }[], fp: string): Promise<SaveMeta> {
  mkdirSync(dirname(dest), { recursive: true });
  const meta: SaveMeta = { version: 1, game, createdAt: Date.now(), fingerprint: fp, files: [], registry: [] };
  const zip = new yazl.ZipFile();
  for (const f of files) {
    const zp = zipPathFor(f.path);
    zip.addFile(f.source ?? f.path, zp, { mtime: new Date(f.mtimeMs) });
    meta.files.push({ path: f.path, zip: zp, size: f.size, mtimeMs: f.mtimeMs });
  }
  registry.forEach((r, i) => {
    const zp = `registro/${i}.reg`;
    zip.addBuffer(Buffer.from('﻿' + r.text.replace(/^﻿/, ''), 'utf16le'), zp);
    meta.registry.push({ key: r.key, zip: zp });
  });
  zip.addBuffer(Buffer.from(JSON.stringify(meta, null, 2)), 'meta.json');
  const tmp = dest + '.part';
  await new Promise<void>((ok, fail) => {
    const out = createWriteStream(tmp);
    zip.outputStream.pipe(out).on('close', ok).on('error', fail);
    zip.end();
  });
  const { renameSync } = await import('node:fs');
  renameSync(tmp, dest);
  return meta;
}

function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((ok, fail) => yauzl.open(file, { lazyEntries: true, autoClose: false }, (err, z) => (err || !z ? fail(err) : ok(z))));
}

async function readEntries(file: string, onEntry: (name: string, data: Buffer) => void) {
  const z = await openZip(file);
  try {
    await new Promise<void>((ok, fail) => {
      z.on('entry', (entry: yauzl.Entry) => {
        if (/\/$/.test(entry.fileName)) { z.readEntry(); return; }
        z.openReadStream(entry, (err, stream) => {
          if (err || !stream) { fail(err); return; }
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('end', () => { onEntry(entry.fileName, Buffer.concat(chunks)); z.readEntry(); });
          stream.on('error', fail);
        });
      });
      z.on('end', ok);
      z.on('error', fail);
      z.readEntry();
    });
  } finally {
    z.close();
  }
}

export async function readSaveMeta(file: string): Promise<SaveMeta> {
  let meta: SaveMeta | null = null;
  await readEntries(file, (name, data) => { if (name === 'meta.json') meta = JSON.parse(data.toString('utf8')); });
  if (!meta) throw new Error('Pacote de save sem meta.json');
  return meta;
}

/** Devolve os arquivos e chaves do pacote para os lugares originais. */
export async function restoreSaveZip(file: string): Promise<SaveMeta> {
  const data = new Map<string, Buffer>();
  await readEntries(file, (name, buf) => data.set(name, buf));
  const metaBuf = data.get('meta.json');
  if (!metaBuf) throw new Error('Pacote de save sem meta.json');
  const meta = JSON.parse(metaBuf.toString('utf8')) as SaveMeta;
  for (const f of meta.files) {
    const buf = data.get(f.zip);
    if (!buf) continue;
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, buf);
    try { utimesSync(f.path, new Date(), new Date(f.mtimeMs)); } catch { /* ignora */ }
  }
  for (const r of meta.registry) {
    const buf = data.get(r.zip);
    if (!buf) continue;
    const tmp = join(tmpdir(), `niwgl-reg-import-${Date.now()}.reg`);
    writeFileSync(tmp, buf);
    try { execFileSync('reg', ['import', tmp], { windowsHide: true, stdio: 'ignore' }); } finally { rmSync(tmp, { force: true }); }
  }
  return meta;
}
