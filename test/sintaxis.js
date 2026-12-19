'use strict';
// Comprueba que todo el JavaScript se puede leer: los archivos .js y los
// <script> que van dentro de las páginas de public/. No arranca nada.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const raiz = path.join(__dirname, '..');
const archivos = ['server.js']
  .concat(fs.readdirSync(path.join(raiz, 'lib')).filter(f => f.endsWith('.js')).map(f => 'lib/' + f))
  .concat(fs.readdirSync(path.join(raiz, 'public')).filter(f => f.endsWith('.js')).map(f => 'public/' + f))
  .concat(fs.readdirSync(__dirname).filter(f => f.endsWith('.js')).map(f => 'test/' + f));
const paginas = fs.readdirSync(path.join(raiz, 'public')).filter(f => f.endsWith('.html')).map(f => 'public/' + f);

let fallos = 0;
function comprobar(nombre, codigo) {
  try {
    // envuelto en una función para admitir 'use strict' y return sin ejecutarlo
    new vm.Script('(function(){' + codigo + '\n})', { filename: nombre });
  } catch (e) {
    fallos++;
    console.error(`✗ ${nombre}: ${e.message}`);
  }
}

for (const f of archivos) {
  const codigo = fs.readFileSync(path.join(raiz, f), 'utf8').replace(/^#!.*\n/, '\n');
  comprobar(f, codigo);
}
for (const f of paginas) {
  const html = fs.readFileSync(path.join(raiz, f), 'utf8');
  const re = /<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi;
  let m, n = 0;
  while ((m = re.exec(html))) {
    const attrs = m[1] || '';
    if (/\bsrc=/.test(attrs) || /type=["']?(application\/json|text\/template)/i.test(attrs)) continue;
    n++;
    comprobar(`${f} (script ${n})`, m[2]);
  }
}

if (fallos) { console.error(`\n${fallos} archivo(s) con errores.`); process.exit(1); }
console.log(`Sintaxis correcta en ${archivos.length} archivos y ${paginas.length} páginas.`);
