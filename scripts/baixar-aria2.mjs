// Baixa o aria2c.exe oficial (release do projeto aria2 no GitHub) para resources/bin.
// É o motor de torrent embutido no launcher. Uso: node scripts/baixar-aria2.mjs
import { createWriteStream, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import yauzl from 'yauzl';

const URL = 'https://github.com/aria2/aria2/releases/download/release-1.37.0/aria2-1.37.0-win-64bit-build1.zip';
const dest = join('resources', 'bin', 'aria2c.exe');
if (existsSync(dest)) {
  console.log('aria2c.exe já existe');
  process.exit(0);
}
mkdirSync(join('resources', 'bin'), { recursive: true });
const r = await fetch(URL);
if (!r.ok) throw new Error(`HTTP ${r.status}`);
const zip = Buffer.from(await r.arrayBuffer());
console.log('sha256 do zip:', createHash('sha256').update(zip).digest('hex'));
await new Promise((ok, fail) => yauzl.fromBuffer(zip, { lazyEntries: true }, (err, z) => {
  if (err) return fail(err);
  z.on('entry', (e) => {
    if (!/aria2c\.exe$/i.test(e.fileName)) return z.readEntry();
    z.openReadStream(e, (err2, s) => {
      if (err2) return fail(err2);
      s.pipe(createWriteStream(dest)).on('close', ok);
    });
  });
  z.on('end', () => ok());
  z.readEntry();
}));
console.log('salvo em', dest);
