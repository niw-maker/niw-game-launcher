// Leitura mínima de executáveis do Windows (PE): arquitetura e DLLs importadas.
// Lê só os pedaços necessários do arquivo (executáveis de jogos passam de 100 MB).
import { closeSync, openSync, readSync } from 'node:fs';

export interface PeInfo { arch: 'x64' | 'x86' | 'outro'; imports: string[]; /** cita "xinput" em algum texto (carregamento dinâmico) */ mentionsXInput: boolean }

function read(fd: number, pos: number, len: number): Buffer {
  const b = Buffer.alloc(len);
  const n = readSync(fd, b, 0, len, pos);
  return b.subarray(0, n);
}

export function readPe(file: string, scanStrings = false): PeInfo | null {
  let fd: number;
  try { fd = openSync(file, 'r'); } catch { return null; }
  try {
    const dos = read(fd, 0, 64);
    if (dos.length < 64 || dos.readUInt16LE(0) !== 0x5a4d) return null;
    const pe = dos.readUInt32LE(0x3c);
    const hdr = read(fd, pe, 24 + 240);
    if (hdr.length < 24 || hdr.readUInt32LE(0) !== 0x4550) return null;
    const machine = hdr.readUInt16LE(4);
    const nsec = hdr.readUInt16LE(6);
    const optSize = hdr.readUInt16LE(20);
    const opt = 24;
    const magic = hdr.readUInt16LE(opt);
    const dirOff = opt + (magic === 0x20b ? 112 : 96);
    const impRva = hdr.length >= dirOff + 16 ? hdr.readUInt32LE(dirOff + 8) : 0;
    const secTab = read(fd, pe + 24 + optSize, nsec * 40);
    const secs: { va: number; vs: number; raw: number; rs: number }[] = [];
    for (let i = 0; i < nsec; i++) {
      const o = i * 40;
      if (o + 40 > secTab.length) break;
      secs.push({ vs: secTab.readUInt32LE(o + 8), va: secTab.readUInt32LE(o + 12), rs: secTab.readUInt32LE(o + 16), raw: secTab.readUInt32LE(o + 20) });
    }
    const off = (rva: number) => { for (const s of secs) if (rva >= s.va && rva < s.va + Math.max(s.vs, s.rs)) return rva - s.va + s.raw; return -1; };
    const cstr = (rva: number) => { const o = off(rva); if (o < 0) return ''; const b = read(fd, o, 260); const z = b.indexOf(0); return b.subarray(0, z < 0 ? b.length : z).toString('latin1'); };
    const imports: string[] = [];
    if (impRva) {
      const io = off(impRva);
      if (io >= 0) {
        const descs = read(fd, io, 20 * 512);
        for (let i = 0; i + 20 <= descs.length; i += 20) {
          const nameRva = descs.readUInt32LE(i + 12);
          if (!nameRva && !descs.readUInt32LE(i)) break;
          const n = cstr(nameRva);
          if (n) imports.push(n.toLowerCase());
        }
      }
    }
    // procura "xinput" no arquivo (jogos que carregam a XInput sozinhos, sem importar: SDL, Unity, Unreal…)
    let mentionsXInput = imports.some((i) => i.startsWith('xinput'));
    if (scanStrings && !mentionsXInput) {
      const needles = [Buffer.from('xinput1_', 'latin1'), Buffer.from('XInput1_', 'latin1'), Buffer.from('XINPUT1_', 'latin1'), Buffer.from('x\0i\0n\0p\0u\0t\x001\0_', 'latin1'), Buffer.from('X\0I\0n\0p\0u\0t\x001\0_', 'latin1'), Buffer.from('xinput9_1_0', 'latin1')];
      const CH = 4 * 1024 * 1024;
      for (let pos = 0; !mentionsXInput; pos += CH - 32) {
        const b = read(fd, pos, CH);
        if (!b.length) break;
        if (needles.some((n) => b.includes(n))) mentionsXInput = true;
        if (b.length < CH) break;
      }
    }
    const arch = machine === 0x8664 ? 'x64' : machine === 0x14c ? 'x86' : 'outro';
    return { arch, imports, mentionsXInput };
  } finally {
    closeSync(fd);
  }
}
