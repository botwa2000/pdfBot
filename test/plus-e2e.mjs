// The free version's limits in the real app (BONI_PLUS=on). Run: xvfb-run -a node test/plus-e2e.mjs
import { _electron as electron } from 'playwright';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeSample } from './unit/helpers.mjs';
import testKey from './test-key.js';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pdfbot-plus-'));
const shots = path.join(root, 'test', '.tmp', 'plus');
fs.mkdirSync(shots, { recursive: true });
const sample = path.join(tmp, 'Seven pages.pdf');
fs.writeFileSync(sample, await makeSample({ n: 7 }));
let failures = 0;
const check = (ok, name) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) failures++;
};
async function launch(dir, on) {
  const app = await electron.launch({ args: [root, sample], env: { ...process.env, PDFBOT_DATA_DIR: dir, PDFBOT_NO_CLOSE_PROMPT: '1', BONI_PLUS: on ? 'on' : '' } });
  const win = await app.firstWindow();
  await win.waitForSelector('body.ready', { timeout: 20000 });
  await win.waitForFunction(() => window.__pdfbot.session.active?.pages.length === 7);
  return { app, win, S: (f, a) => win.evaluate(f, a) };
}
const menu = async (win, text) => {
  await win.click('#btn-more');
  await win.click(`.menu >> text=${text}`);
};
try {
  const used = path.join(tmp, 'used');
  let x = await launch(used, false);
  check((await x.S(() => window.pdfbot.plus())).full, 'switched off: nothing is limited');
  await x.app.close();
  x = await launch(used, true);
  check((await x.S(() => window.pdfbot.plus())).full, 'who had the app before keeps everything');
  await x.app.close();

  // A folder written by a version that knew nothing about limits.
  const old = path.join(tmp, 'old');
  fs.mkdirSync(old);
  fs.writeFileSync(path.join(old, 'pdfbot.json'), JSON.stringify({ settings: { theme: 'light' }, recent: [] }));
  x = await launch(old, true);
  check((await x.S(() => window.pdfbot.plus())).full, 'an update straight from an old version keeps everything');
  await x.app.close();

  x = await launch(path.join(tmp, 'new'), true);
  const { app, win, S } = x;
  await testKey.accept(app);
  // The website is not opened during tests.
  await app.evaluate(({ shell }) => (shell.openExternal = async (u) => (globalThis.opened = u)));
  check(!(await S(() => window.pdfbot.plus())).full, 'a new installation is the free version');
  await menu(win, 'Watermark');
  await win.waitForSelector('dialog[open] >> text=part of BoniPDF Plus');
  await win.screenshot({ path: path.join(shots, '1-watermark.png') });
  await win.click('dialog[open] .dlg-ok');
  await win.waitForTimeout(500);
  const opened = await app.evaluate(() => globalThis.opened);
  check(opened === 'https://bonitool.com/pricing', `the button leads to the price page (${opened})`);
  await menu(win, 'Save as Word');
  await win.waitForSelector('#plus-part');
  await win.screenshot({ path: path.join(shots, '2-word.png') });
  const word = path.join(tmp, 'x.docx');
  await app.evaluate(({ dialog }, f) => (dialog.showSaveDialog = async () => ({ canceled: false, filePath: f })), word);
  await win.click('#plus-part');
  await win.waitForFunction(() => /Saved x\.docx/.test(document.querySelector('#toast').textContent), null, { timeout: 30000 });
  check(fs.statSync(word).size > 1000, 'the first pages can be saved as Word');
  const recognize = async () => {
    await menu(win, 'Recognize text');
    await win.uncheck('#ocr-skip');
    await win.click('dialog[open] .dlg-ok');
    await win.waitForSelector('dialog[open] >> text=up to 5 pages per document');
  };
  await recognize();
  await win.click('#plus-part');
  await win.waitForFunction(() => /Recognized the text of 5 pages/.test(document.querySelector('#toast').textContent), null, { timeout: 90000 });
  check((await S(() => window.__pdfbot.session.active.ocr.size)) === 5, 'text recognition reads five pages');
  await recognize();
  check(/5 pages/.test(await win.textContent('#plus-part')), 'pages read before can be read again');
  await win.click('dialog[open] .dlg-cancel');
  await S(() => window.__pdfbot.go('tool', { tool: 'compress' }));
  await win.click('[data-open]');
  await win.click('.level[data-v=strong]');
  await win.click('#cmp-try');
  await win.waitForSelector('dialog[open] >> text=Clean up');
  await win.click('dialog[open] .dlg-cancel');
  await win.click('.level[data-v=clean]');
  await win.click('#cmp-try');
  await win.waitForSelector('#cmp-save:not([disabled])', { timeout: 30000 });
  check(true, 'cleaning up stays free, smaller files need Plus');
  await S(() => window.__pdfbot.go('settings'));
  await win.waitForSelector('#plus-site');
  await win.locator('#key-state').scrollIntoViewIfNeeded();
  await win.screenshot({ path: path.join(shots, '3-settings.png') });

  await testKey.link(app, `bonipdf://key/${testKey.key(['bonidms'])}`);
  await win.waitForFunction(() => /This key is for BoniDMS/.test(document.querySelector('#toast').textContent));
  check(!(await S(() => window.pdfbot.plus())).full, "another app's key changes nothing");
  await testKey.link(app, `bonipdf://key/${testKey.key(['bonipdf'])}/`);
  await win.waitForFunction(() => /Your key is active/.test(document.querySelector('#toast').textContent));
  check((await S(() => window.pdfbot.plus())).full, 'the link in the e-mail unlocks everything at once');
  await win.waitForSelector('#plus-site', { state: 'detached' });
  await S(() => window.__pdfbot.showDoc(window.__pdfbot.session.docs[0], 'edit'));
  await menu(win, 'Watermark');
  await win.waitForSelector('dialog[open] >> text=Add watermark');
  check(true, 'watermarks open after that');
  await app.close();
} catch (e) {
  failures++;
  console.log('FAIL', e.stack || e);
}
console.log(failures ? `${failures} check(s) failed` : 'All checks passed');
process.exit(failures ? 1 : 0);
