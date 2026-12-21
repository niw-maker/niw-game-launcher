// Copia os pesos gerados pelo treina.py (<treino>.h, com prefixo REDE_) para o Niw Escala, com o prefixo da versão.
// Uso: node exporta.cjs <pasta do treino> <treino>:<versão> ...   (ex.: forte80:forte maior:maior leve:leve)
//      → native/niwescala/rede_<versão>.h com o prefixo <VERSÃO>_
const fs = require('fs');
const path = require('path');
const [pasta, ...pares] = process.argv.slice(2);
const destino = path.join(__dirname, '..');
for (const par of pares.length ? pares : ['forte:forte', 'leve:leve']) {
  const [treino, versao] = par.split(':');
  const origem = path.join(pasta, `${treino}.h`);
  if (!fs.existsSync(origem)) { console.error(`faltou ${origem}`); process.exit(1); }
  const texto = fs.readFileSync(origem, 'utf8').replace(/REDE_/g, `${versao.toUpperCase()}_`);
  fs.writeFileSync(path.join(destino, `rede_${versao}.h`), texto);
  console.log(`rede_${versao}.h (de ${treino}): ${(texto.length / 1024).toFixed(0)} KB`);
}
