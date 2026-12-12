// Leitor mínimo, só leitura, de bancos LevelDB (usado para importar as fontes do Hydra).
// Lê as tabelas .ldb (com blocos Snappy) e o .log; não escreve nada.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function varint(buf: Buffer, pos: number): [number, number] {
  let result = 0;
  let shift = 0;
  for (;;) {
    const b = buf[pos++];
    result += (b & 0x7f) * 2 ** shift;
    if (b < 0x80) return [result, pos];
    shift += 7;
  }
}

/** Descompressão Snappy (formato de bloco). */
export function snappyDecompress(src: Buffer): Buffer {
  let [len, pos] = varint(src, 0);
  const out = Buffer.alloc(len);
  let o = 0;
  while (pos < src.length) {
    const tag = src[pos++];
    const kind = tag & 3;
    if (kind === 0) {
      let n = tag >> 2;
      if (n >= 60) {
        const bytes = n - 59;
        n = 0;
        for (let i = 0; i < bytes; i++) n |= src[pos++] << (8 * i);
      }
      n += 1;
      src.copy(out, o, pos, pos + n);
      pos += n;
      o += n;
      continue;
    }
    let length: number;
    let offset: number;
    if (kind === 1) {
      length = ((tag >> 2) & 7) + 4;
      offset = ((tag >> 5) << 8) | src[pos++];
    } else if (kind === 2) {
      length = (tag >> 2) + 1;
      offset = src.readUInt16LE(pos);
      pos += 2;
    } else {
      length = (tag >> 2) + 1;
      offset = src.readUInt32LE(pos);
      pos += 4;
    }
    for (let i = 0; i < length; i++, o++) out[o] = out[o - offset];
  }
  len = o;
  return out.subarray(0, len);
}

interface Entry { key: Buffer; seq: number; deleted: boolean; value: Buffer }

function readBlock(file: Buffer, offset: number, size: number): Buffer {
  const data = file.subarray(offset, offset + size);
  const type = file[offset + size];
  return type === 1 ? snappyDecompress(data) : data;
}

function* blockEntries(block: Buffer): Generator<[Buffer, Buffer]> {
  const numRestarts = block.readUInt32LE(block.length - 4);
  const end = block.length - 4 - numRestarts * 4;
  let pos = 0;
  let lastKey = Buffer.alloc(0);
  while (pos < end) {
    let shared: number, nonShared: number, valueLen: number;
    [shared, pos] = varint(block, pos);
    [nonShared, pos] = varint(block, pos);
    [valueLen, pos] = varint(block, pos);
    const key = Buffer.concat([lastKey.subarray(0, shared), block.subarray(pos, pos + nonShared)]);
    pos += nonShared;
    const value = block.subarray(pos, pos + valueLen);
    pos += valueLen;
    lastKey = key;
    yield [key, value];
  }
}

function readTable(file: Buffer, out: Entry[]) {
  const footer = file.subarray(file.length - 48);
  let p = 0;
  let metaOff: number, metaSize: number, idxOff: number, idxSize: number;
  [metaOff, p] = varint(footer, p);
  [metaSize, p] = varint(footer, p);
  [idxOff, p] = varint(footer, p);
  [idxSize, p] = varint(footer, p);
  void metaOff; void metaSize;
  for (const [, handle] of blockEntries(readBlock(file, idxOff, idxSize))) {
    let off: number, size: number, q = 0;
    [off, q] = varint(handle, q);
    [size, q] = varint(handle, q);
    for (const [ikey, value] of blockEntries(readBlock(file, off, size))) {
      const tail = ikey.readBigUInt64LE(ikey.length - 8);
      out.push({ key: ikey.subarray(0, ikey.length - 8), seq: Number(tail >> 8n), deleted: (tail & 0xffn) === 0n, value });
    }
  }
}

function readLog(file: Buffer, out: Entry[]) {
  const BLOCK = 32768;
  let pos = 0;
  let pending: Buffer[] = [];
  const records: Buffer[] = [];
  while (pos + 7 <= file.length) {
    const left = BLOCK - (pos % BLOCK);
    if (left < 7) { pos += left; continue; }
    const len = file.readUInt16LE(pos + 4);
    const type = file[pos + 6];
    const data = file.subarray(pos + 7, pos + 7 + len);
    pos += 7 + len;
    if (type === 0 && len === 0) continue;
    if (type === 1) records.push(data);
    else if (type === 2) pending = [data];
    else if (type === 3) pending.push(data);
    else if (type === 4) { pending.push(data); records.push(Buffer.concat(pending)); pending = []; }
  }
  for (const r of records) {
    if (r.length < 12) continue;
    let seq = Number(r.readBigUInt64LE(0));
    const count = r.readUInt32LE(8);
    let p = 12;
    for (let i = 0; i < count && p < r.length; i++, seq++) {
      const tag = r[p++];
      let klen: number;
      [klen, p] = varint(r, p);
      const key = r.subarray(p, p + klen);
      p += klen;
      if (tag === 1) {
        let vlen: number;
        [vlen, p] = varint(r, p);
        out.push({ key, seq, deleted: false, value: r.subarray(p, p + vlen) });
        p += vlen;
      } else {
        out.push({ key, seq, deleted: true, value: Buffer.alloc(0) });
      }
    }
  }
}

/** Lê o banco inteiro e devolve o valor mais recente de cada chave. */
export function readLevelDb(dir: string): Map<string, Buffer> {
  const entries: Entry[] = [];
  for (const f of readdirSync(dir)) {
    try {
      if (/\.(ldb|sst)$/i.test(f)) readTable(readFileSync(join(dir, f)), entries);
      else if (/^\d+\.log$/i.test(f)) readLog(readFileSync(join(dir, f)), entries);
    } catch { /* arquivo corrompido ou em escrita: ignora */ }
  }
  entries.sort((a, b) => a.seq - b.seq);
  const out = new Map<string, Buffer>();
  for (const e of entries) {
    const k = e.key.toString('utf8');
    if (e.deleted) out.delete(k); else out.set(k, e.value);
  }
  return out;
}
