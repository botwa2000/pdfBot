'use strict';
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, nativeTheme, Menu, session } = require('electron');
const sec = require('./security');
const { Store } = require('./store');
const keys = require('./keys');
const plus = require('./plus');
const { Recovery } = require('./recovery');
const fonts = require('./fonts');

const { v } = sec;

// Tests (and power users) can point BoniPDF at a separate data folder.
if (process.env.PDFBOT_DATA_DIR) app.setPath('userData', path.resolve(process.env.PDFBOT_DATA_DIR));
else moveOldDataFolder('pdfBot');

/** The app was called pdfBot before: carry its settings and recent list over to the new folder once. */
function moveOldDataFolder(oldName) {
  try {
    const now = app.getPath('userData');
    const old = path.join(path.dirname(now), oldName);
    if (old.toLowerCase() !== now.toLowerCase() && fs.existsSync(old) && !fs.existsSync(now)) fs.renameSync(old, now);
  } catch {
    // The old folder is in use or locked: start with a fresh one rather than not starting.
  }
}

// app://   serves the UI (instead of file://).
// pdfb://  serves recent-document thumbnails and pages being printed, only to the app's own pages.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 'pdfb', privileges: { standard: true, secure: true } },
]);

const DEFAULT_SETTINGS = {
  theme: 'system',
  author: '',
  defaultZoom: 'width',
  restoreSession: false,
  introHidden: false,
  recentColors: [],
};

const MAX_OPEN = 1024 * 1024 * 1024;
const PDF_FILTER = { name: 'PDF documents', extensions: ['pdf'] };
const IMAGE_FILTER = { name: 'Pictures', extensions: ['png', 'jpg', 'jpeg'] };

let win = null;
let store = null;
let thumbsDir = '';
let recovery = null;
let dirty = false;
let forceClose = false;
let linkedKey = null; // what came of a key from an app link, until the window asks
let pendingOpen = []; // files passed on the command line before the window was ready
const printJobs = new Map(); // job id → [JPEG bytes]

function settings() {
  return { ...DEFAULT_SETTINGS, ...store.settings };
}

function argvFiles(argv) {
  return argv.slice(1).filter((a) => !a.startsWith('-') && /\.(pdf|png|jpe?g)$/i.test(a) && !sec.isUncPath(a)).map((a) => path.resolve(a));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
      const files = argvFiles(argv);
      if (files.length) send('open:files', openFromPaths(files));
      if (takeLinkedKey(argv)) send('key:linked');
    }
  });
  app.whenReady().then(start);
}

/** Checks a key and keeps it when it is right; a wrong one leaves the stored one alone. */
function saveKey(text) {
  const r = keys.check(text);
  if (r.status === 'ok') store.setSettings({ activationKey: keys.clean(text) });
  return r;
}
/** The button in the e-mail opens BoniPDF with the key. */
function takeLinkedKey(argv) {
  const key = plus.keyInLink(argv);
  if (key) linkedKey = saveKey(key);
  return !!key;
}

app.on('window-all-closed', () => {
  store?.flush();
  // A normal exit: unsaved changes were saved or deliberately discarded.
  try {
    recovery?.clear();
  } catch {
    /* ignore */
  }
  app.quit();
});

/** Errors also go to pdfbot.log in the data folder (kept under 1 MB) for troubleshooting. */
function startLog(dataDir) {
  const file = path.join(dataDir, 'pdfbot.log');
  try {
    if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, `${file}.old`);
  } catch {
    /* no log yet */
  }
  const write = (level, args) => {
    const line = `${new Date().toISOString()} ${level} ${args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`;
    fs.appendFile(file, line, { mode: 0o600 }, () => {});
  };
  const origError = console.error;
  console.error = (...a) => {
    origError(...a);
    write('ERROR', a);
  };
  process.on('uncaughtException', (e) => write('FATAL', [e]));
  process.on('unhandledRejection', (e) => write('ERROR', ['unhandled rejection', e instanceof Error ? e : String(e)]));
  write('INFO', [`BoniPDF ${app.getVersion()} started on ${process.platform}`]);
}

function start() {
  sec.hardenApp(app, session);
  const dataDir = app.getPath('userData');
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  startLog(dataDir);
  store = new Store(path.join(dataDir, 'pdfbot.json'));
  const usedBefore = Object.keys(store.settings).length > 0 || store.recent().length > 0;
  store.setSettings({ early: plus.early(store.settings.early, usedBefore) });
  takeLinkedKey(process.argv);
  thumbsDir = path.join(dataDir, 'thumbs');
  recovery = new Recovery(path.join(dataDir, 'recovery'));
  fs.mkdirSync(thumbsDir, { recursive: true, mode: 0o700 });
  nativeTheme.themeSource = settings().theme;
  pendingOpen = argvFiles(process.argv);

  registerProtocols();
  registerIpc();
  Menu.setApplicationMenu(null);
  createWindow();
}

function createWindow() {
  const bounds = sanitizeBounds(store.settings.window);
  win = new BrowserWindow({
    ...bounds,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: 'BoniPDF',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111418' : '#F6F7F9',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  if (store.settings.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadURL(`${sec.APP_ORIGIN}/index.html`);

  win.webContents.on('before-input-event', (_e, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && !app.isPackaged) win.webContents.toggleDevTools();
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit' && win && !win.isDestroyed()) setTimeout(() => win?.loadURL(`${sec.APP_ORIGIN}/index.html`), 500);
  });
  const saveBounds = () => {
    if (!win || win.isDestroyed()) return;
    const patch = { maximized: win.isMaximized() };
    if (!win.isMaximized() && !win.isMinimized()) patch.window = win.getBounds();
    store.setSettings(patch);
  };
  win.on('resize', debounce(saveBounds, 500));
  win.on('move', debounce(saveBounds, 500));
  win.on('close', (e) => {
    saveBounds();
    if (dirty && !forceClose && !process.env.PDFBOT_NO_CLOSE_PROMPT) {
      const r = dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['Close without saving', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Unsaved changes',
        message: 'You have unsaved changes.',
        detail: 'If you close BoniPDF now, your changes will be lost.',
      });
      if (r !== 0) e.preventDefault();
    }
  });
  win.on('closed', () => {
    win = null;
  });
}

function sanitizeBounds(b) {
  const ok = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
  if (!b || !ok(b.width, 960, 16000) || !ok(b.height, 620, 16000)) return { width: 1440, height: 920 };
  const out = { width: b.width, height: b.height };
  if (ok(b.x, -16000, 16000) && ok(b.y, -16000, 16000)) Object.assign(out, { x: b.x, y: b.y });
  return out;
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function withHeaders(res, extra = {}) {
  const headers = new Headers(res.headers);
  for (const [k, val] of Object.entries({ ...sec.SECURITY_HEADERS, ...extra })) headers.set(k, val);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const notFound = () => new Response('not found', { status: 404, headers: { 'X-Content-Type-Options': 'nosniff' } });

function registerProtocols() {
  // The UI's own files. Anything outside src/renderer is refused (path traversal guard).
  protocol.handle('app', async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return notFound();
    const file = sec.resolveAppFile(req.url);
    if (!file) return notFound();
    const res = await net.fetch(pathToFileURL(file).toString(), { bypassCustomProtocolHandlers: true }).catch(() => null);
    if (!res || !res.ok) return notFound();
    const extra = {};
    if (file.endsWith('.mjs')) extra['Content-Type'] = 'text/javascript';
    if (file.endsWith('.wasm')) extra['Content-Type'] = 'application/wasm';
    return withHeaders(res, extra);
  });

  // pdfb://thumb/<id>       → thumbnail of a recent document (PNG made by the window)
  // pdfb://print/<job>/<n>  → page n of a print job (JPEG made by the window)
  protocol.handle('pdfb', async (req) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return notFound();
    if (req.initiatorOrigin !== undefined && req.initiatorOrigin !== sec.APP_ORIGIN) return new Response('forbidden', { status: 403 });
    const url = new URL(req.url);
    const imgHeaders = { 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'no-store' };
    if (url.host === 'thumb' && /^\/\d{1,15}$/.test(url.pathname)) {
      const file = path.join(thumbsDir, `${Number(url.pathname.slice(1))}.png`);
      if (!fs.existsSync(file)) return notFound();
      const res = await net.fetch(pathToFileURL(file).toString(), { bypassCustomProtocolHandlers: true }).catch(() => null);
      if (!res) return notFound();
      return withHeaders(res, { ...imgHeaders, 'Content-Type': 'image/png' });
    }
    const m = /^\/(\d{1,9})\/(\d{1,6})$/.exec(url.pathname);
    if (url.host === 'print' && m) {
      const pages = printJobs.get(Number(m[1]));
      const bytes = pages?.[Number(m[2])];
      if (!bytes) return notFound();
      return new Response(bytes, { headers: { ...sec.SECURITY_HEADERS, ...imgHeaders, 'Content-Type': 'image/jpeg' } });
    }
    return notFound();
  });
}

/**
 * Every IPC handler checks that the call comes from the app's own page and validates
 * its arguments before touching the file system.
 */
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!sec.isTrustedFrame(e.senderFrame, [win?.webContents])) throw new Error('untrusted sender');
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof sec.ValidationError) throw new Error(`invalid request: ${err.message}`);
      throw err;
    }
  });
}

// ---------------- files ----------------
function kindOfPath(p) {
  return /\.pdf$/i.test(p) ? 'pdf' : /\.(png|jpe?g)$/i.test(p) ? 'image' : null;
}

/** Adds a PDF to BoniPDF's recent list and to Windows' recent items (taskbar jump list). */
function rememberFile(file, st) {
  const e = store.touch(file, { size: st.size, mtime: st.mtimeMs });
  if (process.platform === 'win32') {
    try {
      app.addRecentDocument(file);
    } catch {
      /* cosmetic */
    }
  }
  return e;
}

/** Reads a file the user chose. PDFs are remembered in the recent list; pictures are not. */
function readChosen(file, remember = true) {
  const kind = kindOfPath(file);
  if (!kind) return { name: path.basename(file), error: 'unsupported file type' };
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return { name: path.basename(file), error: 'file not found' };
  }
  if (!st.isFile()) return { name: path.basename(file), error: 'not a file' };
  if (st.size > (kind === 'pdf' ? MAX_OPEN : sec.MAX_IMAGE)) return { name: path.basename(file), error: 'file is too large' };
  const bytes = new Uint8Array(fs.readFileSync(file));
  if (kind === 'pdf' && !sec.isPdf(bytes)) return { name: path.basename(file), error: 'this is not a PDF file' };
  if (kind === 'image' && !sec.isPng(bytes) && !sec.isJpeg(bytes)) return { name: path.basename(file), error: 'this picture is not a PNG or JPEG' };
  const out = { name: path.basename(file), kind, bytes, size: st.size, readOnly: !canWrite(file) };
  if (kind === 'pdf' && remember) out.id = rememberFile(file, st).id;
  if (kind === 'image') out.type = sec.isPng(bytes) ? 'png' : 'jpg';
  return out;
}

function canWrite(file) {
  try {
    fs.accessSync(file, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function openFromPaths(paths, remember = true) {
  return paths.map((p) => readChosen(p, remember));
}

/** Atomic write: a failed save never destroys the existing file. */
function writeAtomic(file, bytes) {
  const tmp = path.join(path.dirname(file), `.~${path.basename(file)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, bytes);
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // Windows refuses to replace a file another program has open: try a plain overwrite.
    try {
      fs.writeFileSync(file, bytes);
      fs.rmSync(tmp, { force: true });
    } catch {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
  }
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let i = 2; fs.existsSync(p) && i < 10000; i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

function defaultDir() {
  const last = store.settings.lastDir;
  if (typeof last === 'string' && fs.existsSync(last)) return last;
  return app.getPath('documents');
}

function rememberDir(file) {
  store.setSettings({ lastDir: path.dirname(file) });
}

const EXPORT_TYPES = {
  pdf: { filter: PDF_FILTER, check: sec.isPdf },
  png: { filter: { name: 'PNG picture', extensions: ['png'] }, check: sec.isPng },
  jpg: { filter: { name: 'JPEG picture', extensions: ['jpg'] }, check: sec.isJpeg },
  txt: { filter: { name: 'Text', extensions: ['txt'] }, check: () => true },
  docx: { filter: { name: 'Word document', extensions: ['docx'] }, check: sec.isZip },
};

function registerIpc() {
  // ----- opening -----
  handle('files:pick', async (opts = {}) => {
    const kinds = v.oneOf(opts.kinds || 'pdf', ['pdf', 'image', 'both']);
    const multi = opts.multi === true;
    const remember = opts.remember !== false;
    const filters = kinds === 'pdf' ? [PDF_FILTER] : kinds === 'image' ? [IMAGE_FILTER] : [{ name: 'PDFs and pictures', extensions: ['pdf', 'png', 'jpg', 'jpeg'] }, PDF_FILTER, IMAGE_FILTER];
    const r = await dialog.showOpenDialog(win, {
      title: opts.title ? v.str(opts.title, 80) : 'Open',
      defaultPath: defaultDir(),
      properties: ['openFile', ...(multi ? ['multiSelections'] : [])],
      filters,
    });
    if (r.canceled || !r.filePaths.length) return [];
    rememberDir(r.filePaths[0]);
    return openFromPaths(r.filePaths, remember);
  });
  handle('files:openPaths', (paths, opts = {}) => openFromPaths(v.openPaths(paths), opts.remember !== false));
  handle('files:openRecent', (id) => {
    const r = store.recentById(v.id(id));
    if (!r) return { error: 'not in the recent list' };
    return readChosen(r.path);
  });
  handle('files:pending', () => {
    const list = pendingOpen;
    pendingOpen = [];
    return openFromPaths(list);
  });

  // ----- saving -----
  // Save over the file the document was opened from (only ever a file the user opened).
  handle('files:save', (id, bytes) => {
    const r = store.recentById(v.id(id));
    const data = v.pdfBytes(bytes);
    if (!r || kindOfPath(r.path) !== 'pdf') return { error: 'unknown document' };
    writeAtomic(r.path, data);
    const st = fs.statSync(r.path);
    store.updateRecent(r.id, { size: st.size, mtime: st.mtimeMs, opened: new Date().toISOString() });
    return { id: r.id, name: r.name, size: st.size };
  });
  handle('files:saveAs', async (bytes, name) => {
    const data = v.pdfBytes(bytes);
    const r = await dialog.showSaveDialog(win, { title: 'Save as', defaultPath: path.join(defaultDir(), v.fileName(name || 'document.pdf')), filters: [PDF_FILTER] });
    if (r.canceled || !r.filePath) return null;
    let file = r.filePath;
    if (!/\.pdf$/i.test(file)) file += '.pdf';
    writeAtomic(file, data);
    rememberDir(file);
    const st = fs.statSync(file);
    const e = rememberFile(file, st);
    return { id: e.id, name: e.name, size: st.size };
  });
  // Export one file of another type (a page as a picture, the text…).
  handle('files:export', async (bytes, name, type) => {
    const t = v.oneOf(type, Object.keys(EXPORT_TYPES));
    const data = v.bytes(bytes);
    if (!EXPORT_TYPES[t].check(data)) throw new Error('invalid request: wrong file content');
    const r = await dialog.showSaveDialog(win, { title: 'Export', defaultPath: path.join(defaultDir(), v.fileName(name, `.${t}`)), filters: [EXPORT_TYPES[t].filter] });
    if (r.canceled || !r.filePath) return null;
    let file = r.filePath;
    if (!file.toLowerCase().endsWith(`.${t}`)) file += `.${t}`;
    writeAtomic(file, data);
    rememberDir(file);
    return { name: path.basename(file) };
  });
  // Several files into a folder the user picks (split, export pages as pictures). Never overwrites.
  handle('files:saveMany', async (files, title) => {
    if (!Array.isArray(files) || !files.length || files.length > 5000) throw new Error('invalid request: bad files');
    const list = files.map((f) => {
      const ext = path.extname(String(f?.name || '')).slice(1).toLowerCase().replace('jpeg', 'jpg');
      const t = v.oneOf(ext, Object.keys(EXPORT_TYPES));
      const data = v.bytes(f.bytes);
      if (!EXPORT_TYPES[t].check(data)) throw new Error('invalid request: wrong file content');
      return { name: v.fileName(f.name, `.${t}`), data };
    });
    const r = await dialog.showOpenDialog(win, { title: title ? v.str(title, 80) : 'Choose a folder', defaultPath: defaultDir(), properties: ['openDirectory', 'createDirectory'], buttonLabel: 'Save here' });
    if (r.canceled || !r.filePaths.length) return null;
    const dir = r.filePaths[0];
    store.setSettings({ lastDir: dir });
    const written = [];
    for (const f of list) {
      const p = uniquePath(dir, f.name);
      fs.writeFileSync(p, f.data, { flag: 'wx' });
      written.push(path.basename(p));
    }
    return { dir, count: written.length, first: written[0] };
  });
  handle('files:showInFolder', (id) => {
    const r = store.recentById(v.id(id));
    if (r && fs.existsSync(r.path)) shell.showItemInFolder(r.path);
  });
  handle('files:showDir', (dir) => {
    const d = v.str(dir, 1024);
    if (!sec.isUncPath(d) && path.isAbsolute(d) && fs.existsSync(d) && fs.statSync(d).isDirectory()) shell.openPath(d);
  });

  // ----- recent documents -----
  handle('recent:list', () =>
    store.recent().map((r) => ({
      id: r.id, name: r.name, folder: path.dirname(r.path), size: r.size || 0, pages: r.pages || 0, opened: r.opened || '', fav: !!r.fav,
      exists: fs.existsSync(r.path), thumb: fs.existsSync(path.join(thumbsDir, `${r.id}.png`)), mtime: r.mtime || 0,
    })),
  );
  handle('recent:update', (id, patch) => {
    const p = {};
    if (patch && 'fav' in patch) p.fav = v.bool(patch.fav);
    if (patch && 'pages' in patch) p.pages = v.num(patch.pages, 0, 1e6);
    store.updateRecent(v.id(id), p);
  });
  handle('recent:setFav', (ids, fav) => {
    const on = v.bool(fav);
    for (const id of v.ids(ids)) store.updateRecent(id, { fav: on });
  });
  handle('recent:thumb', (id, png) => {
    const r = store.recentById(v.id(id));
    const data = v.bytes(png, 4 * 1024 * 1024);
    if (!r || !sec.isPng(data)) return;
    fs.writeFileSync(path.join(thumbsDir, `${r.id}.png`), data, { mode: 0o600 });
  });
  handle('recent:remove', (ids) => {
    for (const r of store.removeRecent(v.ids(ids))) fs.rmSync(path.join(thumbsDir, `${r.id}.png`), { force: true });
  });
  handle('recent:clear', () => {
    const keep = store.recent().filter((r) => r.fav).map((r) => r.id);
    const drop = store.recent().filter((r) => !keep.includes(r.id)).map((r) => r.id);
    for (const r of store.removeRecent(drop)) fs.rmSync(path.join(thumbsDir, `${r.id}.png`), { force: true });
  });

  // ----- fonts, signatures, settings -----
  handle('fonts:list', () => fonts.listFonts());
  handle('fonts:get', (id, style) => fonts.readFont(v.str(id, 40), v.oneOf(style, fonts.STYLES)));
  handle('signatures:list', () => store.signatures());
  handle('signatures:add', (dataUrl) => store.addSignature(v.signature(dataUrl)));
  handle('signatures:remove', (i) => store.removeSignature(v.num(i, 0, 20)));
  handle('settings:get', () => settings());
  handle('settings:set', (patch) => {
    const p = v.settingsPatch(patch);
    store.setSettings(p);
    if (p.theme) nativeTheme.themeSource = p.theme;
    return settings();
  });

  // The stored key is checked again at every use, so editing the settings file gains nothing.
  handle('key:get', () => keys.check(store.settings.activationKey));
  handle('key:set', (text) => {
    return saveKey(v.str(text, 1000, { allowEmpty: true }));
  });
  handle('key:linked', () => {
    const r = linkedKey;
    linkedKey = null;
    return r;
  });
  handle('plus:get', () => plus.state(store.settings.activationKey, store.settings.early));

  // ----- app -----
  handle('app:info', () => ({ version: app.getVersion(), electron: process.versions.electron, platform: process.platform, dataDir: app.getPath('userData') }));
  handle('app:openDataDir', () => shell.openPath(app.getPath('userData')));
  handle('app:openUrl', (url) => (sec.openExternalSafe(v.str(url, 2000)) ? 'ok' : 'blocked'));
  handle('app:log', (msg) => console.error('[window]', v.str(String(msg), 2000, { allowEmpty: true })));
  // ----- crash recovery (see recovery.js) -----
  handle('recovery:put', (key, state, blobs, keep) => recovery.put(key, state, blobs, keep));
  handle('recovery:drop', (key) => recovery.drop(key));
  handle('recovery:list', () => recovery.list());
  handle('recovery:load', (key) => recovery.load(key));
  handle('recovery:clear', () => recovery.clear());
  handle('app:setDirty', (d) => {
    dirty = v.bool(d);
  });
  // A link inside a PDF: only web/mail links, and only after the user agrees.
  handle('app:openDocLink', async (url) => {
    const safe = sec.safeDocLink(v.str(url, 4000));
    if (!safe) return 'blocked';
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      buttons: ['Open', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Open link',
      message: 'This document links to a web page. Open it in your browser?',
      detail: safe.length > 300 ? `${safe.slice(0, 300)}…` : safe,
    });
    if (response !== 0) return 'cancelled';
    await shell.openExternal(safe);
    return 'ok';
  });

  // ----- printing: the window renders each page to a JPEG; a hidden window prints them -----
  let printSeq = 0;
  handle('print:pages', async (pages, opts = {}) => {
    if (!Array.isArray(pages) || !pages.length || pages.length > 3000) throw new Error('invalid request: bad pages');
    const list = pages.map((p) => {
      const b = v.bytes(p, 30 * 1024 * 1024);
      if (!sec.isJpeg(b)) throw new Error('invalid request: not a JPEG');
      return b;
    });
    const landscape = opts.landscape === true;
    const job = ++printSeq;
    printJobs.set(job, list);
    const pw = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, webSecurity: true, devTools: false },
    });
    try {
      await pw.loadURL(`${sec.APP_ORIGIN}/print.html#${job}.${list.length}`);
      for (let i = 0; i < 600 && pw.webContents.getTitle() !== 'ready'; i++) await new Promise((r) => setTimeout(r, 100));
      return await new Promise((resolve) => {
        pw.webContents.print({ silent: false, printBackground: true, landscape, margins: { marginType: 'none' } }, (ok, reason) => resolve({ printed: ok, reason: ok ? '' : reason }));
      });
    } finally {
      printJobs.delete(job);
      if (!pw.isDestroyed()) pw.destroy();
    }
  });
}

function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}
