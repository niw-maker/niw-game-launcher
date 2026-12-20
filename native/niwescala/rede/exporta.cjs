// Copia os pesos gerados pelo treina.py (<nome>.h, com prefixo REDE_) para o Niw Escala com o prefixo da versão.
// Uso: node exporta.cjs <pasta do treino>   →  native/niwescala/rede_forte.h e rede_leve.h
const fs = require('fs');
const path = require('path');
const pasta = process.argv[2];
const destino = path.join(__dirname, '..');
for (const [nome, prefixo] of [['forte', 'FORTE_'], ['leve', 'LEVE_']]) {
  const origem = path.join(pasta, `${nome}.h`);
  if (!fs.existsSync(origem)) { console.error(`faltou ${origem}`); process.exit(1); }
  const texto = fs.readFileSync(origem, 'utf8').replace(/REDE_/g, prefixo);
  fs.writeFileSync(path.join(destino, `rede_${nome}.h`), texto);
  console.log(`rede_${nome}.h: ${(texto.length / 1024).toFixed(0)} KB`);
}
