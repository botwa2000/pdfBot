'use strict';
// System fonts BoniPDF can embed into PDFs. Only the font files listed here can ever be
// read (no path comes from the window): the window asks for a font by its id.
const fs = require('fs');
const path = require('path');

const WIN = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'Fonts');

// [id, name shown, CSS family, { regular, bold, italic, boldItalic } file names]
const WINDOWS_FONTS = [
  ['arial', 'Arial', 'Arial', ['arial.ttf', 'arialbd.ttf', 'ariali.ttf', 'arialbi.ttf']],
  ['calibri', 'Calibri', 'Calibri', ['calibri.ttf', 'calibrib.ttf', 'calibrii.ttf', 'calibriz.ttf']],
  ['cambria', 'Cambria', 'Cambria', ['cambria.ttc', 'cambriab.ttf', 'cambriai.ttf', 'cambriaz.ttf']],
  ['segoe', 'Segoe UI', 'Segoe UI', ['segoeui.ttf', 'segoeuib.ttf', 'segoeuii.ttf', 'segoeuiz.ttf']],
  ['verdana', 'Verdana', 'Verdana', ['verdana.ttf', 'verdanab.ttf', 'verdanai.ttf', 'verdanaz.ttf']],
  ['tahoma', 'Tahoma', 'Tahoma', ['tahoma.ttf', 'tahomabd.ttf', null, null]],
  ['georgia', 'Georgia', 'Georgia', ['georgia.ttf', 'georgiab.ttf', 'georgiai.ttf', 'georgiaz.ttf']],
  ['times', 'Times New Roman', 'Times New Roman', ['times.ttf', 'timesbd.ttf', 'timesi.ttf', 'timesbi.ttf']],
  ['trebuchet', 'Trebuchet MS', 'Trebuchet MS', ['trebuc.ttf', 'trebucbd.ttf', 'trebucit.ttf', 'trebucbi.ttf']],
  ['garamond', 'Garamond', 'Garamond', ['GARA.TTF', 'GARABD.TTF', 'GARAIT.TTF', null]],
  ['couriernew', 'Courier New', 'Courier New', ['cour.ttf', 'courbd.ttf', 'couri.ttf', 'courbi.ttf']],
  ['consolas', 'Consolas', 'Consolas', ['consola.ttf', 'consolab.ttf', 'consolai.ttf', 'consolaz.ttf']],
  ['comic', 'Comic Sans MS', 'Comic Sans MS', ['comic.ttf', 'comicbd.ttf', 'comici.ttf', 'comicz.ttf']],
  ['segoesymbol', 'Segoe UI Symbol', 'Segoe UI Symbol', ['seguisym.ttf', null, null, null]],
  ['segoescript', 'Segoe Script', 'Segoe Script', ['segoesc.ttf', 'segoescb.ttf', null, null]],
  ['inkfree', 'Ink Free', 'Ink Free', ['Inkfree.ttf', null, null, null]],
].map(([id, name, css, files]) => ({ id, name, css, files: files.map((f) => f && path.join(WIN, f)) }));

// Linux (used by the tests) and macOS: a few common fonts, when present.
const OTHER_FONTS = [
  ['dejavu', 'DejaVu Sans', 'DejaVu Sans', ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-BoldOblique.ttf']],
  ['dejavuserif', 'DejaVu Serif', 'DejaVu Serif', ['/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf', null, null]],
  ['liberation', 'Liberation Sans', 'Liberation Sans', ['/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-BoldItalic.ttf']],
  ['macarial', 'Arial', 'Arial', ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Italic.ttf', '/System/Library/Fonts/Supplemental/Arial Bold Italic.ttf']],
].map(([id, name, css, files]) => ({ id, name, css, files }));

const STYLES = ['regular', 'bold', 'italic', 'boldItalic'];
const MAX_FONT = 40 * 1024 * 1024;

let cache = null;

function exists(f) {
  try {
    return !!f && fs.statSync(f).isFile();
  } catch {
    return false;
  }
}

/** Fonts available on this PC: [{ id, name, css, styles: { regular: true, bold: false, … } }]. */
function listFonts() {
  if (!cache) {
    const all = process.platform === 'win32' ? WINDOWS_FONTS : OTHER_FONTS;
    cache = all
      .map((f) => ({ ...f, have: f.files.map(exists) }))
      .filter((f) => f.have[0] && !/\.ttc$/i.test(f.files[0]));
  }
  return cache.map((f) => ({ id: f.id, name: f.name, css: f.css, styles: Object.fromEntries(STYLES.map((s, i) => [s, f.have[i]])) }));
}

/** Font file bytes by id and style; falls back to the regular face. */
function readFont(id, style) {
  listFonts();
  const f = cache.find((x) => x.id === id);
  if (!f) return null;
  let i = STYLES.indexOf(style);
  if (i < 0 || !f.have[i]) i = 0;
  const file = f.files[i];
  if (/\.ttc$/i.test(file)) return null; // font collections can't be embedded by pdf-lib
  const st = fs.statSync(file);
  if (st.size > MAX_FONT) return null;
  return new Uint8Array(fs.readFileSync(file));
}

module.exports = { listFonts, readFont, STYLES };
