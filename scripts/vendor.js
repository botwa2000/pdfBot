// Copies the third-party browser files the UI needs into src/renderer/vendor (gitignored).
// Runs automatically after `npm install` / `npm ci` ("prepare").
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const nm = path.join(root, 'node_modules');
const out = path.join(root, 'src', 'renderer', 'vendor');

const copies = [
  // pdf.js: renders pages, text, links and form fields
  ['pdfjs-dist/build/pdf.min.mjs', 'pdfjs/pdf.min.mjs'],
  ['pdfjs-dist/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.min.mjs'],
  ['pdfjs-dist/LICENSE', 'pdfjs/LICENSE'],
  ['pdfjs-dist/cmaps', 'pdfjs/cmaps'],
  ['pdfjs-dist/standard_fonts', 'pdfjs/standard_fonts'],
  ['pdfjs-dist/wasm', 'pdfjs/wasm'],
  ['pdfjs-dist/iccs', 'pdfjs/iccs'],
  // pdf-lib (maintained fork with encryption): writes the edited PDF
  ['@cantoo/pdf-lib/dist/pdf-lib.esm.min.js', 'pdf-lib/pdf-lib.esm.min.js'],
  ['@cantoo/pdf-lib/LICENSE.md', 'pdf-lib/LICENSE.md'],
  // fontkit: embeds TrueType fonts (subsetted)
  ['@pdf-lib/fontkit/dist/fontkit.es.min.js', 'fontkit/fontkit.es.min.js'],
  ['@pdf-lib/fontkit/LICENSE', 'fontkit/LICENSE'],
  ['pako/dist/pako.min.js', 'fontkit/pako.min.js'],
];

fs.rmSync(out, { recursive: true, force: true });
let n = 0;
for (const [from, to] of copies) {
  const src = path.join(nm, from);
  if (!fs.existsSync(src)) {
    if (/LICENSE/.test(from)) continue;
    throw new Error(`missing ${from}`);
  }
  const dest = path.join(out, to);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
  n++;
}
// fontkit imports "pako" by bare name; point it at the vendored copy (browsers need a path).
const fk = path.join(out, 'fontkit', 'fontkit.es.min.js');
const src = fs.readFileSync(fk, 'utf8');
const fixed = src.replace(/from\s*"pako"/, 'from"./pako.esm.mjs"');
if (fixed === src) throw new Error('fontkit: pako import not found');
fs.writeFileSync(fk, fixed);
// pako 1.x is a classic script that sets window.pako; wrap it as a module.
fs.writeFileSync(path.join(out, 'fontkit', 'pako.esm.mjs'), "import './pako.min.js';\nexport default globalThis.pako;\n");
console.log(`vendored ${n} entries to ${path.relative(root, out)}`);
