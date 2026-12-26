// Screenshots for the Microsoft Store listing, made with invented sample documents.
// Usage: node test/store-shots.mjs [folder]   (default: store/screenshots)
// Every name, address, number and amount below is made up.
import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PDFLib } from './unit/helpers.mjs';

const root = path.resolve(import.meta.dirname, '..');
const OUT = path.resolve(process.argv[2] || path.join(root, 'store', 'screenshots'));
const SIZE = { width: 1600, height: 900 };
const { PDFDocument, StandardFonts, rgb } = PDFLib;
const GREY = rgb(0.35, 0.38, 0.42);
const TEXT = rgb(0.12, 0.13, 0.16);

const para = [
  'This agreement is made between Greenfield Studio (the "Supplier")',
  'and Harbour Books Ltd (the "Client"). It covers the design of a new',
  'website, including text, pictures and a small online shop.',
];
const contract = [
  { title: 'Service agreement', lines: [...para, '', 'Start of work: 12 January 2027', 'Delivery: 30 April 2027', 'Total price: 8,400.00 EUR', '', 'The price includes two rounds of changes.', 'Further changes are charged by the hour.'], sign: true },
  { title: '1. Scope of work', lines: ['The Supplier plans, designs and builds the website.', 'The Client provides texts and pictures in time.', '', 'Milestones', 'January    First drafts', 'February   Design approved', 'March      Shop and content', 'April      Tests and launch'] },
  { title: '2. Payment', bars: [30, 40, 30], lines: ['30 % when the agreement is signed', '40 % when the design is approved', '30 % after the launch', '', 'Invoices are due within 14 days.'] },
  { title: '3. Rights', lines: ['After full payment the Client may use all results', 'without limits in time or place.', '', 'The Supplier may show the website as a reference.'] },
  { title: '4. Confidentiality', lines: ['Both sides keep confidential information private,', 'also after the end of this agreement.'] },
  { title: 'Appendix: Price list', bars: [80, 60, 45, 25], lines: ['Concept and design    3,200.00 EUR', 'Programming           3,600.00 EUR', 'Online shop           1,100.00 EUR', 'Training                500.00 EUR'] },
];
const report = [
  { title: 'Annual report 2026', bars: [35, 50, 65, 90], lines: ['Harbour Books Ltd', '', 'Sales grew in every quarter.', 'Two new shops opened in spring.'] },
  { title: 'Our customers', bars: [90, 70, 40], lines: ['Most customers come back within three months.', 'Audio books are the fastest growing group.'] },
  { title: 'Outlook 2027', bars: [60, 75, 95], lines: ['A new website, a reading club', 'and longer opening hours on Saturdays.'] },
];
const invoice = [{ title: 'Invoice 2026-118', lines: ['Riverside Printing', '', '500 flyers, A5, full colour     145.00 EUR', '50 posters, A2                  210.00 EUR', 'Total amount                    355.00 EUR', '', 'Thank you for your order!'] }];
const guide = [{ title: 'Travel guide Lisbon', bars: [70, 45, 85], lines: ['Three days on foot and by tram', '', 'Day 1  Old town and castle', 'Day 2  Riverside and museums', 'Day 3  Day trip to the coast'] }, { title: 'Good to know', lines: ['Trams are crowded at noon.', 'Many museums close on Mondays.'] }];
const files = [['Travel guide.pdf', guide, [0.7, 0.35, 0.15]], ['Printing invoice.pdf', invoice, [0.45, 0.25, 0.55]], ['Annual report 2026.pdf', report, [0.1, 0.5, 0.42]], ['Service agreement.pdf', contract, [0.14, 0.36, 0.75]]];

async function makePdf(pages, color) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const c = rgb(...color);
  pages.forEach((p, n) => {
    const page = doc.addPage([595, 842]);
    page.drawRectangle({ x: 0, y: 822, width: 595, height: 20, color: c });
    page.drawText(p.title, { x: 60, y: 740, size: 26, font: bold, color: c });
    p.lines.forEach((l, i) => page.drawText(l, { x: 60, y: 695 - i * 22, size: 13, font: /total|milestones/i.test(l) ? bold : font, color: TEXT }));
    (p.bars || []).forEach((b, i) => page.drawRectangle({ x: 60 + i * 110, y: 260, width: 80, height: b * 2, color: c, opacity: 0.45 + i * 0.15 }));
    if (p.sign) {
      page.drawLine({ start: { x: 60, y: 300 }, end: { x: 260, y: 300 }, thickness: 0.8, color: GREY });
      page.drawText('Greenfield Studio', { x: 60, y: 284, size: 10, font, color: GREY });
      page.drawLine({ start: { x: 320, y: 300 }, end: { x: 520, y: 300 }, thickness: 0.8, color: GREY });
      page.drawText('Harbour Books Ltd', { x: 320, y: 284, size: 10, font, color: GREY });
    }
    page.drawText(`${n + 1}`, { x: 530, y: 40, size: 10, font, color: GREY });
  });
  return doc.save();
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bonipdf-shots-'));
fs.mkdirSync(OUT, { recursive: true });
const paths = [];
for (const [name, pages, color] of files) {
  paths.push(path.join(tmp, name));
  fs.writeFileSync(paths.at(-1), await makePdf(pages, color));
}
const agreement = paths.at(-1);

const app = await electron.launch({ args: [root, ...paths], env: { ...process.env, PDFBOT_DATA_DIR: path.join(tmp, 'data'), PDFBOT_NO_CLOSE_PROMPT: '1' } });
try {
  const win = await app.firstWindow();
  const S = (fn, arg) => win.evaluate(fn, arg);
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s.width, s.height), SIZE);
  await win.setViewportSize(SIZE);
  await win.emulateMedia({ colorScheme: 'light' });
  await win.waitForSelector('body.ready');
  await win.waitForFunction((n) => window.__pdfbot.session.docs.length === n, paths.length);
  const shot = async (name) => {
    await win.mouse.move(SIZE.width / 2, SIZE.height - 2);
    await win.waitForTimeout(900);
    await win.screenshot({ path: path.join(OUT, `${name}.png`) });
    console.log(name);
  };
  const show = async (mode) => {
    await S((m) => window.__pdfbot.showDoc(window.__pdfbot.session.docs.find((d) => d.name.startsWith('Service')), m), mode);
    await win.waitForTimeout(700);
  };

  // 1. Highlight, a marked line and a frame on a contract.
  await show('edit');
  const box = await win.locator('.pg').first().boundingBox();
  const at = (x, y) => [box.x + (x / 595) * box.width, box.y + ((842 - y) / 842) * box.height];
  const drag = async (a, b, steps = 8) => {
    await win.mouse.move(...at(...a));
    await win.mouse.down();
    await win.mouse.move(...at(...b), { steps });
    await win.mouse.up();
  };
  await win.keyboard.press('l');
  await win.waitForTimeout(400);
  for (const y of [607, 563]) await drag([62, y + 3], [235, y + 3]);
  await S(() => {
    window.__pdfbot.editor.shape = 'rect';
    window.__pdfbot.editor.setTool('shape');
  });
  await drag([54, 578], [250, 554]);
  await win.keyboard.press('Escape');
  await win.keyboard.press('Escape');
  await shot('1-edit');

  // 2. Edit the text that is already there.
  await win.keyboard.press('e');
  await win.waitForSelector('.pg .tl');
  await win.mouse.click(...at(100, 589));
  await win.waitForSelector('.obj-text [contenteditable]');
  await win.keyboard.press('Control+a');
  await win.keyboard.type('Delivery: 15 May 2027');
  await shot('2-edit-text');
  await win.keyboard.press('Escape');
  await win.keyboard.press('v');

  // 3. All pages at a glance.
  await show('organize');
  await win.waitForFunction(() => document.querySelectorAll('.ot-img img.loaded').length >= 6);
  await S(() => window.__pdfbot.organizer.setSel(window.__pdfbot.session.active.pages.slice(1, 3).map((p) => p.id)));
  await shot('3-pages');

  // 4. Merge.
  await win.click('.sidebar [data-tool="merge"]');
  await S(async (list) => window.__pdfbot.tools.addMergeFiles(await window.pdfbot.openPaths(list, { remember: false })), [agreement, ...paths.slice(0, 3)]);
  await shot('4-merge');

  // 5. Recent documents.
  await win.click('.sidebar [data-base="recent"]');
  await win.waitForSelector('.dtile');
  await shot('5-documents');

  // 6. Dark.
  await win.emulateMedia({ colorScheme: 'dark' });
  await win.click('.sidebar [data-route="settings"]');
  await win.click('#set-theme [data-v="dark"]');
  await show('edit');
  await S(() => window.__pdfbot.editor.select([]));
  await shot('6-dark');
} finally {
  await app.close();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
