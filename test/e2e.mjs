// End-to-end check of the real app: launches Electron, opens a PDF, edits, organizes, saves,
// and visits every page. Screenshots go to test/.tmp/shots. Run: xvfb-run -a node test/e2e.mjs
import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeSample, PDFLib, GREY_JPEG, pdfjsLib, unzip } from './unit/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = path.join(root, 'test', '.tmp');
const shots = path.join(tmp, 'shots');
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(shots, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfbot-e2e-'));

const sample = path.join(tmp, 'Contract sample.pdf');
fs.writeFileSync(sample, await makeSample({ n: 5 }));
const second = path.join(tmp, 'Appendix.pdf');
fs.writeFileSync(second, await makeSample({ n: 2, form: false, outline: false }));
const photo = path.join(tmp, 'photo.jpg');
fs.writeFileSync(photo, GREY_JPEG);

let failures = 0;
const check = (cond, msg) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${msg}`);
  if (!cond) failures++;
};

const errors = [];
let app;
let win;
async function launch(args) {
  // After a simulated crash Windows may need a moment to release the old instance.
  for (let attempt = 1; ; attempt++) {
    try {
      app = await electron.launch({
        args: [root, ...args],
        env: { ...process.env, PDFBOT_DATA_DIR: dataDir, PDFBOT_NO_CLOSE_PROMPT: '1' },
      });
      break;
    } catch (e) {
      if (attempt >= 4) throw e;
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  win = await app.firstWindow();
  win.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`);
  });
  win.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await win.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900));
}
await launch([sample]);

const shot = async (name) => {
  await win.waitForTimeout(350);
  await win.screenshot({ path: path.join(shots, `${name}.png`) });
};
const S = (fn, arg) => win.evaluate(fn, arg);

try {
  await win.waitForSelector('body.ready', { timeout: 20000 });
  // The command-line file opens in the editor.
  await win.waitForFunction(() => window.__pdfbot.session.active?.pages.length === 5, null, { timeout: 15000 });
  check(true, 'opened the PDF passed on the command line');
  await win.waitForFunction(() => document.querySelectorAll('.th-img img[src]').length >= 3, null, { timeout: 15000 });
  await shot('01-editor');

  // Add text with the mouse.
  await win.keyboard.press('t');
  const pg = await win.$('.pg');
  const box = await pg.boundingBox();
  await win.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.55);
  await win.waitForSelector('.obj-text [contenteditable]', { timeout: 5000 });
  await win.keyboard.type('Approved by BoniPDF ✓');
  await win.keyboard.press('Escape');
  const texts = await S(() => window.__pdfbot.session.active.pages[0].objects.filter((o) => o.type === 'text').map((o) => o.text));
  check(texts.includes('Approved by BoniPDF ✓'), `typed text box (${JSON.stringify(texts)})`);

  // Font names contain quotation marks: every style after them must still reach the page.
  const styled = await S(() => {
    const d = window.__pdfbot.session.active;
    const o = d.pages[0].objects.find((x) => x.type === 'text');
    const was = { color: o.color, bold: o.bold, size: o.size };
    const css = () => {
      window.__pdfbot.editor.renderOverlay(d.pages[0], true);
      const c = getComputedStyle(document.querySelector(`.pg-objs [data-id="${o.id}"] .obj-c`));
      return [c.color, c.fontWeight, c.fontSize].join(' ');
    };
    Object.assign(o, { color: '#c62828', bold: true, size: 17 });
    const now = css();
    Object.assign(o, was);
    css();
    return now;
  });
  check(styled === 'rgb(198, 40, 40) 700 17px', `text on the page has its colour, weight and size (${styled})`);

  // Draw a rectangle.
  await S(() => {
    window.__pdfbot.editor.shape = 'rect';
    window.__pdfbot.editor.setTool('shape');
  });
  await win.mouse.move(box.x + 60, box.y + 60);
  await win.mouse.down();
  await win.mouse.move(box.x + 200, box.y + 140, { steps: 6 });
  await win.mouse.up();
  const rects = await S(() => window.__pdfbot.session.active.pages[0].objects.filter((o) => o.type === 'rect').length);
  check(rects === 1, 'drew a rectangle');

  // Highlight a line of text.
  await win.keyboard.press('Escape');
  await win.keyboard.press('l');
  await win.waitForTimeout(400);
  const lineY = box.y + box.height * (60 / 500);
  await win.mouse.move(box.x + box.width * 0.08, lineY);
  await win.mouse.down();
  await win.mouse.move(box.x + box.width * 0.35, lineY + 4, { steps: 6 });
  await win.mouse.up();
  const hl = await S(() => window.__pdfbot.session.active.pages[0].objects.filter((o) => o.type === 'highlight').length);
  check(hl === 1, 'highlighted text');

  // Fill in the form field.
  await win.keyboard.press('v');
  const ff = await win.$('.ff[data-field="name"]');
  check(!!ff, 'form field shown');
  if (ff) {
    await ff.click();
    await win.keyboard.type('Jane Doe');
  }
  await win.keyboard.press('Escape');
  // Select the rectangle and look at the properties panel.
  await S(() => {
    const d = window.__pdfbot.session.active;
    window.__pdfbot.editor.select([d.pages[0].objects.find((o) => o.type === 'rect').id]);
  });
  await shot('02-editor-edited');

  // Edit existing text.
  await win.keyboard.press('e');
  await win.waitForSelector('.tl', { timeout: 5000 });
  const tl = await win.$('.pg .tl');
  await tl.click();
  await win.waitForSelector('.obj-text [contenteditable]', { timeout: 5000 });
  await win.keyboard.press('Control+a');
  await win.keyboard.type('First page (edited)');
  await win.keyboard.press('Escape');
  const covered = await S(() => window.__pdfbot.session.active.pages[0].objects.some((o) => o.type === 'text' && o.cover && o.text === 'First page (edited)'));
  check(covered, 'replaced a line of the document text');
  await shot('03-edit-text');

  // Find.
  await win.keyboard.press('Control+f');
  await win.keyboard.type('Keep');
  await win.waitForFunction(() => /1/.test(document.querySelector('#find-count')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  const fc = await win.textContent('#find-count');
  check(/1/.test(fc), `find shows a match (${fc})`);
  await shot('04-find');
  await win.keyboard.press('Escape');

  // Drag across two lines on page 3 to edit them as one paragraph.
  await win.keyboard.press('e');
  await S(() => window.__pdfbot.editor.goTo(2));
  await win.waitForFunction(() => document.querySelectorAll('.pg')[2]?.querySelectorAll('.tl').length >= 2, null, { timeout: 8000 });
  const [l1, l2] = await win.$$('.pg:nth-child(3) .tl');
  const b1 = await l1.boundingBox();
  const b2 = await l2.boundingBox();
  await win.mouse.move(b1.x + 5, b1.y + b1.height / 2);
  await win.mouse.down();
  await win.mouse.move(b2.x + 20, b2.y + b2.height / 2, { steps: 8 });
  await win.mouse.up();
  await win.waitForSelector('.obj-text [contenteditable]', { timeout: 5000 });
  await win.keyboard.press('Control+a');
  await win.keyboard.type('Chapter three');
  await win.keyboard.press('Enter');
  await win.keyboard.type('New paragraph text');
  await win.keyboard.press('Escape');
  const para = await S(() => window.__pdfbot.session.active.pages[2].objects.find((o) => o.cover)?.text);
  check(para === 'Chapter three\nNew paragraph text', `edited two lines as a paragraph (${JSON.stringify(para)})`);
  await shot('04b-edit-paragraph');
  await win.keyboard.press('v');

  // Organize: rotate page 2, delete page 5, insert a PDF.
  await win.click('#seg-mode [data-mode="organize"]');
  await win.waitForSelector('.otile', { timeout: 5000 });
  await win.waitForFunction(() => document.querySelectorAll('.ot-img img.loaded').length >= 5, null, { timeout: 15000 });
  const tiles = await win.$$('.otile');
  await tiles[1].click();
  await win.waitForTimeout(100);
  await win.click('#org-selbar [data-a="rr"]');
  await tiles[4].click();
  await win.keyboard.press('Delete');
  const pages = await S(() => window.__pdfbot.session.active.pages.map((p) => p.rot || 0));
  check(pages.length === 4 && pages[1] === 90, `rotated and deleted pages (${JSON.stringify(pages)})`);
  await S(async (file) => {
    const doc = window.__pdfbot.session.active;
    const [r] = await window.pdfbot.openPaths([file], { remember: false });
    const { pagesFromPdf } = await import('./js/docs.js');
    const ps = await pagesFromPdf(doc, r.bytes, r.name);
    doc.change('Insert', () => doc.insertPages(ps, doc.pages.length));
  }, second);
  await S(() => window.__pdfbot.organizer.setSel([window.__pdfbot.session.active.pages[1].id, window.__pdfbot.session.active.pages[2].id]));
  await shot('05-organize');
  check(await S(() => window.__pdfbot.session.active.pages.length === 6), 'inserted pages from another PDF');

  // Watermark + page numbers through the model (dialogs are covered by unit tests).
  await S(() => {
    const d = window.__pdfbot.session.active;
    d.change('Watermark', () => (d.watermark = { text: 'DRAFT', size: 70, color: '#d32f2f', opacity: 0.15, angle: 45, pages: 'all', font: 'helv', bold: true }));
    d.change('Header', () => (d.headerFooter = { header: {}, footer: { center: 'Page {page} of {pages}' }, size: 10, color: '#333333', margin: 28, start: 1, pages: 'all', font: 'helv' }));
  });
  await win.click('#seg-mode [data-mode="edit"]');
  await win.waitForTimeout(600);
  await shot('06-editor-watermark');

  // Save over the file (Ctrl+S) and verify it with pdf.js.
  await win.keyboard.press('Control+s');
  await win.waitForFunction(() => !window.__pdfbot.session.active.dirty, null, { timeout: 20000 });
  const pdfjs = await pdfjsLib();
  const saved = new Uint8Array(fs.readFileSync(sample));
  const savedCopy = saved.slice();
  const pdf = await pdfjs.getDocument({ data: saved.slice(), isEvalSupported: false, verbosity: 0 }).promise;
  check(pdf.numPages === 6, `saved file has 6 pages (${pdf.numPages})`);
  const t1 = (await (await pdf.getPage(1)).getTextContent()).items.map((i) => i.str).join(' ');
  check(t1.includes('Approved by BoniPDF') && t1.includes('First page (edited)') && t1.includes('Page 1 of 6') && t1.includes('DRAFT'), `page 1 text: ${t1.slice(0, 120)}`);
  check(!t1.replace('Page 1 of 6', '').includes('Page 1'), 'the replaced line is gone from the saved file');
  if (process.platform === 'win32') check(t1.includes('BoniPDF ✓'), 'symbols are saved with a Windows symbol font (✓)');
  const t3 = (await (await pdf.getPage(3)).getTextContent()).items.map((i) => i.str).join(' ');
  check(t3.includes('Chapter three') && t3.includes('New paragraph text') && !t3.includes('Keep this line'), `page 3 paragraph saved: ${t3.slice(0, 120)}`);
  const rot = (await pdf.getPage(2)).rotate;
  check(rot === 90, `page 2 rotated (${rot})`);
  const fields = await (await pdf.getPage(1)).getAnnotations();
  check(fields.some((a) => a.fieldName === 'name' && a.fieldValue === 'Jane Doe'), 'form value saved');
  const lib = await PDFLib.PDFDocument.load(savedCopy);
  check(lib.getPageCount() === 6, 'pdf-lib reads the saved file');

  // Home.
  await win.click('.sidebar [data-base="recent"]');
  await win.waitForSelector('.dtile', { timeout: 5000 });
  await win.waitForFunction(() => document.querySelector('.dtile img')?.complete, null, { timeout: 8000 }).catch(() => {});
  await shot('07-home');
  await win.click('#seg-size [data-size="list"]');
  await shot('08-home-list');
  await win.click('#seg-size [data-size="medium"]');

  // Tools.
  for (const t of ['merge', 'split', 'images', 'compress', 'protect']) {
    await win.click(`.sidebar [data-tool="${t}"]`);
    await win.waitForTimeout(200);
  }
  await win.click('.sidebar [data-tool="merge"]');
  await S(async (files) => {
    const results = await window.pdfbot.openPaths(files, { remember: false });
    await window.__pdfbot.tools.addMergeFiles(results);
  }, [sample, second, photo]);
  await shot('09-merge');
  await win.click('#merge-go');
  await win.waitForFunction(() => window.__pdfbot.state.route === 'doc' && window.__pdfbot.session.active?.name === 'Merged.pdf', null, { timeout: 15000 });
  check(await S(() => window.__pdfbot.session.active.pages.length === 9), 'merged 6 + 2 + 1 pages');
  await win.waitForTimeout(800);
  await shot('10-merged-organize');

  await win.click('.sidebar [data-tool="split"]');
  await S(async (f) => {
    const [r] = await window.pdfbot.openPaths([f], { remember: false });
    await window.__pdfbot.tools.loadSplit(r);
  }, sample);
  await shot('11-split');
  await win.click('.sidebar [data-tool="compress"]');
  await S(async (f) => {
    const [r] = await window.pdfbot.openPaths([f], { remember: false });
    await window.__pdfbot.tools.loadCompress(r);
  }, sample);
  await win.click('.level[data-v="medium"]');
  await win.click('#cmp-try');
  await win.waitForSelector('.level.on em', { timeout: 30000 });
  await shot('12-compress');
  await win.click('.sidebar [data-tool="images"]');
  await S(async (f) => {
    const r = await window.pdfbot.openPaths([f], { remember: false });
    await window.__pdfbot.tools.addImages(r);
  }, photo);
  await shot('13-images');
  await win.click('.sidebar [data-route="settings"]');
  await win.waitForSelector('.keys');
  await shot('14-settings');

  // Dark theme.
  await win.click('#set-theme [data-v="dark"]');
  await S(() => window.__pdfbot.showDoc(window.__pdfbot.session.docs[0], 'edit'));
  await win.waitForTimeout(800);
  await shot('15-dark-editor');
  await win.click('.sidebar [data-base="recent"]');
  await shot('16-dark-home');
  await win.click('.sidebar [data-route="settings"]');
  await win.click('#set-theme [data-v="system"]');

  // Signature dialog renders.
  await S(() => window.__pdfbot.showDoc(window.__pdfbot.session.docs[0], 'edit'));
  await win.keyboard.press('s');
  await win.waitForSelector('#sig-pad');
  const pad = await (await win.$('#sig-pad')).boundingBox();
  await win.mouse.move(pad.x + 40, pad.y + 80);
  await win.mouse.down();
  for (let i = 0; i < 20; i++) await win.mouse.move(pad.x + 40 + i * 18, pad.y + 80 + Math.sin(i / 2) * 30);
  await win.mouse.up();
  await shot('17-signature');
  await win.click('.dlg-ok');
  await win.waitForTimeout(500);
  check(await S(() => window.__pdfbot.session.active.pages.some((p) => p.objects.some((o) => o.type === 'image'))), 'placed a signature');

  // A scanned page (a picture of text) → Recognize text (OCR) in English and Russian.
  await S(async () => {
    const { pagesFromImages, addDoc } = await import('./js/docs.js');
    const { DocModel } = await import('./js/model.js');
    const c = document.createElement('canvas');
    c.width = 1240;
    c.height = 1754;
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#111';
    g.font = '52px Arial, "DejaVu Sans", sans-serif';
    g.fillText('Invoice number 4711', 120, 220);
    g.fillText('Счёт оплачен полностью', 120, 330);
    g.font = '36px Arial, "DejaVu Sans", sans-serif';
    g.fillText('Thank you for your business.', 120, 440);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const doc = new DocModel({ name: 'Scan.pdf' });
    doc.pages = await pagesFromImages(doc, [{ bytes: new Uint8Array(await blob.arrayBuffer()), type: 'png', name: 'scan.png' }], { fit: 'a4' });
    doc.markUnsaved();
    addDoc(doc);
    window.__pdfbot.showDoc(doc, 'edit');
  });
  await win.waitForTimeout(600);
  await S(() => { window.__pdfbot.editor.hooks.recognize([window.__pdfbot.session.active.pages[0].id]); });
  await win.waitForSelector('.ocr-langs');
  await win.check('.ocr-langs input[value="rus"]');
  await shot('18-ocr-dialog');
  await win.click('.dlg-ok');
  await win.waitForFunction(() => window.__pdfbot.session.active.ocr.size === 1, null, { timeout: 120000 });
  const ocrText = await S(() => [...window.__pdfbot.session.active.ocr.values()][0].lines.map((l) => l.str).join(' | '));
  check(/Invoice/.test(ocrText) && /4711/.test(ocrText) && /оплачен/.test(ocrText), `recognized English and Russian text (${ocrText})`);
  await win.keyboard.press('Control+f');
  await win.fill('#find-input', 'invoice');
  await win.waitForFunction(() => /1 of 1/.test(document.querySelector('#find-count')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
  check(/1 of 1/.test(await win.textContent('#find-count')), `find works in recognized text (${await win.textContent('#find-count')})`);
  await win.keyboard.press('Escape');
  await win.keyboard.press('e');
  await win.waitForFunction(() => document.querySelectorAll('.pg .tl').length >= 3, null, { timeout: 5000 }).catch(() => {});
  check(await S(() => document.querySelectorAll('.pg .tl').length >= 3), 'recognized lines can be edited with Edit text');
  await shot('19-ocr-edit-text');

  // Link tool: drag an area, type a web address.
  await win.keyboard.press('j');
  const sp = await (await win.$('.pg')).boundingBox();
  await win.mouse.move(sp.x + 80, sp.y + 300);
  await win.mouse.down();
  await win.mouse.move(sp.x + 300, sp.y + 340, { steps: 5 });
  await win.mouse.up();
  await win.waitForSelector('#ask-input', { state: 'visible' });
  await win.fill('#ask-input', 'example.com/pay');
  await win.click('#ask-ok');
  const link = await S(() => window.__pdfbot.session.active.pages[0].objects.find((o) => o.type === 'link'));
  check(link?.url === 'https://example.com/pay', `added a link (${link?.url})`);
  await shot('20-link');
  await win.keyboard.press('v');

  // The saved file is searchable and has the link.
  const scanPdf = await S(async () => {
    const { buildBytes } = await import('./js/docs.js');
    return [...(await buildBytes(window.__pdfbot.session.active))];
  });
  const sp1 = await (await pdfjs.getDocument({ data: Uint8Array.from(scanPdf), isEvalSupported: false, verbosity: 0 }).promise).getPage(1);
  const scanText = (await sp1.getTextContent()).items.map((i) => i.str).join(' ');
  check(/Invoice/.test(scanText) && /оплачен/.test(scanText), `saved scan is searchable: ${scanText.slice(0, 80)}`);
  check((await sp1.getAnnotations()).some((a) => a.subtype === 'Link' && a.url === 'https://example.com/pay'), 'saved scan has the link');

  // Save as Word (the save dialog is answered in the main process).
  const docxFile = path.join(tmp, 'Scan.docx');
  await app.evaluate(({ dialog }, file) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  }, docxFile);
  await S(async () => {
    const { exportWord } = await import('./js/docs.js');
    await exportWord(window.__pdfbot.session.active);
  });
  const docx = unzip(fs.readFileSync(docxFile));
  const wordXml = docx.get('word/document.xml')?.toString('utf8') || '';
  check(/Invoice number 4711/.test(wordXml) && /оплачен/.test(wordXml), 'Word export has the recognized text');

  // Crash recovery: autosave, kill the app, start again, recover.
  await S(() => window.__pdfbot.autosave());
  const recDir = path.join(dataDir, 'recovery');
  check(fs.existsSync(recDir) && fs.readdirSync(recDir).length >= 1, `unsaved documents written for recovery (${fs.existsSync(recDir) ? fs.readdirSync(recDir).length : 0})`);
  const old = app.process();
  const gone = new Promise((r) => (old.exitCode !== null ? r() : old.once('exit', r)));
  // Like a real crash, take the whole app down (on Windows its helper processes would
  // otherwise keep the single-instance lock).
  if (process.platform === 'win32') execSync(`taskkill /PID ${old.pid} /T /F`, { stdio: 'ignore' });
  else old.kill('SIGKILL');
  await gone;
  await new Promise((r) => setTimeout(r, 1500));
  await launch([]);
  await win.waitForSelector('.intro', { timeout: 20000 });
  check((await win.locator('.intro-slide').count()) === 5, 'five slides introduce the app when it starts without a file');
  for (let i = 1; i <= 5; i++) {
    await win.waitForTimeout(400);
    await shot(`20-intro-${i}`);
    if (i < 5) await win.click('[data-intro=next]');
  }
  await win.check('.intro-hide');
  await win.click('[data-intro=next]');
  check((await S(() => window.pdfbot.getSettings())).introHidden === true, 'the slides can be switched off');
  check((await S(() => window.pdfbot.setKey('BONIPDF-ABC'))).status === 'invalid' && (await S(() => window.pdfbot.getKey())).status === 'none', 'a wrong activation key is refused and not kept');
  await win.waitForSelector('#confirm[open]', { timeout: 20000 });
  await shot('21-recover-prompt');
  await win.click('#confirm-ok');
  await win.waitForFunction(() => window.__pdfbot.session.docs.some((d) => d.name === 'Scan.pdf'), null, { timeout: 20000 });
  const rec = await S(() => {
    const d = window.__pdfbot.session.docs.find((x) => x.name === 'Scan.pdf');
    return { dirty: d.dirty, ocr: d.ocr.size, link: d.pages[0].objects.some((o) => o.type === 'link'), image: d.pages[0].objects.some((o) => o.type === 'image') };
  });
  check(rec.dirty && rec.ocr === 1 && rec.link && rec.image, `recovered the scan with its text and link (${JSON.stringify(rec)})`);
  await win.waitForTimeout(600);
  await shot('22-recovered');
} catch (e) {
  failures++;
  console.log('FAIL', e.stack || e);
  const note = await win?.textContent('#toast').catch(() => '');
  if (note) console.log('     message on screen:', note);
  await shot('zz-failure').catch(() => {});
} finally {
  const relevant = errors.filter((e) => !/Autofill|DevTools|Electron Security Warning/.test(e));
  if (relevant.length) {
    console.log('Console errors:');
    for (const e of relevant) console.log('  ', e.slice(0, 400));
  }
  check(relevant.filter((e) => e.startsWith('error') || e.startsWith('pageerror')).length === 0, 'no errors in the window console');
  await app.close().catch(() => {});
  fs.rmSync(dataDir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
