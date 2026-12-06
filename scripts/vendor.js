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
  // fontkit (the fork made for this pdf-lib): embeds TrueType fonts, subsetted
  ['@cantoo/fontkit/dist/fontkit.umd.min.js', 'fontkit/fontkit.umd.min.js'],
  ['@cantoo/fontkit/LICENSE', 'fontkit/LICENSE'],
  // Tesseract: text recognition (OCR) for scanned pages, fully offline
  ['tesseract.js/dist/tesseract.esm.min.js', 'tesseract/tesseract.esm.min.js'],
  ['tesseract.js/dist/worker.min.js', 'tesseract/worker.min.js'],
  ['tesseract.js/LICENSE.md', 'tesseract/LICENSE.md'],
  ['tesseract.js-core/LICENSE', 'tesseract/core/LICENSE'],
  ...['lstm', 'simd-lstm', 'relaxedsimd-lstm'].map((v) => [`tesseract.js-core/tesseract-core-${v}.wasm.js`, `tesseract/core/tesseract-core-${v}.wasm.js`]),
];
// OCR languages (compact "best_int" models). Keep in sync with OCR_LANGS in src/renderer/js/ocr.js.
const OCR_LANGS = ['eng', 'deu', 'fra', 'spa', 'ita', 'rus', 'ukr'];
for (const l of OCR_LANGS) copies.push([`@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`, `tesseract/lang/${l}.traineddata.gz`]);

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
// fontkit's self-contained build declares `var fontkit`; turn it into an ES module.
const fk = path.join(out, 'fontkit', 'fontkit.umd.min.js');
const src = fs.readFileSync(fk, 'utf8');
if (!/^"use strict";var fontkit=/.test(src)) throw new Error('fontkit: unexpected build');
fs.writeFileSync(path.join(out, 'fontkit', 'fontkit.mjs'), `${src.replace(/\/\/# sourceMappingURL=.*$/m, '')}\nexport default fontkit;\n`);
fs.rmSync(fk);
console.log(`vendored ${n} entries to ${path.relative(root, out)}`);
