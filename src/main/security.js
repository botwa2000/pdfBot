'use strict';
// Central security policy for BoniPDF. See SECURITY.md for the threat model.
//
// The rule of thumb: PDF files are untrusted. They are parsed only inside the sandboxed
// window (pdf.js and pdf-lib run there), never in this Node.js process. The main process
// only reads and writes files the user picked and checks everything the window asks for.
const path = require('path');
const { shell } = require('electron');

const APP_ORIGIN = 'app://pdfbot';
const RENDERER_DIR = path.join(__dirname, '..', 'renderer');

// The only web pages the app may open, and only in the user's browser.
const EXTERNAL_HOSTS = new Set(['bonitool.com']);

// The UI is fully offline: these are the only URL schemes the app's pages may load.
const ALLOWED_SCHEMES = new Set(['app:', 'pdfb:', 'blob:', 'data:', 'devtools:', 'chrome-extension:']);

// pdf.js needs a worker (its own file), a few WebAssembly image decoders (JPEG 2000,
// JBIG2) and to fetch its own font/CMap data from app://. Nothing can reach the network.
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' pdfb: blob: data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "frame-src 'none'",
  "media-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
};

/** IPC may only come from the app's own top-level page. */
function isTrustedFrame(frame, expectedContents) {
  if (!frame) return false;
  if (frame.origin !== APP_ORIGIN) return false;
  if (frame.parent) return false;
  if (expectedContents && !expectedContents.some((wc) => wc && !wc.isDestroyed() && wc.mainFrame === frame)) return false;
  return true;
}

// ---------- input validation for IPC ----------
class ValidationError extends Error {}
const fail = (msg) => {
  throw new ValidationError(msg);
};

const MAX_PDF = 1024 * 1024 * 1024; // 1 GB
const MAX_IMAGE = 200 * 1024 * 1024;

const v = {
  id(x) {
    if (!Number.isSafeInteger(x) || x < 1) fail('bad id');
    return x;
  },
  ids(x, max = 10000) {
    if (!Array.isArray(x) || x.length > max) fail('bad id list');
    return x.map(v.id);
  },
  bool(x) {
    if (typeof x !== 'boolean') fail('bad boolean');
    return x;
  },
  num(x, lo, hi) {
    if (typeof x !== 'number' || !Number.isFinite(x) || x < lo || x > hi) fail('bad number');
    return x;
  },
  str(x, max = 200, { allowEmpty = false } = {}) {
    if (typeof x !== 'string') fail('bad string');
    if (x.includes('\0')) fail('bad string');
    const s = x.trim();
    if (s.length > max) fail('string too long');
    if (!s && !allowEmpty) fail('empty string');
    return s;
  },
  oneOf(x, values) {
    if (!values.includes(x)) fail('bad value');
    return x;
  },
  /** Bytes sent from the window (a finished PDF or picture). */
  bytes(x, max = MAX_PDF) {
    if (!(x instanceof Uint8Array)) fail('bad bytes');
    if (x.length === 0 || x.length > max) fail('bad size');
    return x;
  },
  pdfBytes(x) {
    v.bytes(x);
    if (!isPdf(x)) fail('not a PDF');
    return x;
  },
  /** A file name the window suggests. Only the base name is kept and made safe for Windows. */
  fileName(x, ext = '.pdf') {
    let s = v.str(x, 240);
    s = path.basename(s.replace(/\\/g, '/'));
    s = s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '');
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = `_${s}`;
    if (!s) s = 'document';
    if (!s.toLowerCase().endsWith(ext)) s += ext;
    return s;
  },
  /**
   * Paths of files dropped on the window. Must be absolute local paths of a type BoniPDF opens.
   * UNC/network paths (\\server\share) are refused: a crafted path could make Windows send the
   * user's credentials to another machine. Network files can still be opened with the file picker.
   */
  openPaths(x) {
    if (!Array.isArray(x) || x.length > 200) fail('bad paths');
    return x.map((p) => {
      const s = v.str(p, 1024);
      if (isUncPath(s)) fail('network files must be opened with the file picker');
      if (!path.isAbsolute(s)) fail('path must be absolute');
      if (!OPEN_EXT.test(s)) fail('unsupported file type');
      return path.resolve(s);
    });
  },
  settingsPatch(p) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) fail('bad settings');
    const out = {};
    if ('introHidden' in p) out.introHidden = v.bool(p.introHidden);
    if ('theme' in p) out.theme = v.oneOf(p.theme, ['system', 'light', 'dark']);
    if ('author' in p) out.author = v.str(p.author, 120, { allowEmpty: true });
    if ('defaultZoom' in p) out.defaultZoom = v.oneOf(p.defaultZoom, ['width', 'page', '100']);
    if ('restoreSession' in p) out.restoreSession = v.bool(p.restoreSession);
    if ('recentColors' in p) {
      if (!Array.isArray(p.recentColors) || p.recentColors.length > 12) fail('bad colors');
      out.recentColors = p.recentColors.map((c) => {
        if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c)) fail('bad color');
        return c.toLowerCase();
      });
    }
    return out;
  },
  /** A saved signature: a small PNG as a data URL. */
  signature(x) {
    const s = v.str(x, 600000);
    if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s)) fail('bad signature');
    return s;
  },
};

const OPEN_EXT = /\.(pdf|png|jpe?g)$/i;

function isPdf(bytes) {
  // "%PDF-" within the first 1 KB (some files have a few junk bytes in front).
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(1024, bytes.length)).toString('latin1');
  return head.includes('%PDF-');
}

function isPng(b) {
  return b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
}
/** ZIP container (.docx). */
function isZip(b) {
  return b.length > 22 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;
}

function isJpeg(b) {
  return b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}

function isUncPath(p) {
  return /^[\\/]{2}/.test(p);
}

/** Opens a web page in the user's browser, only for allow-listed https hosts. */
function openExternalSafe(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || !EXTERNAL_HOSTS.has(u.hostname) || u.username || u.password) return false;
  shell.openExternal(u.toString());
  return true;
}

/**
 * Locks down every web contents the app creates: no navigation, no new windows,
 * no <webview>, no permissions, no downloads, no network.
 * Links inside PDFs are opened in the browser only after the user confirms (see main.js).
 */
function hardenApp(app, session) {
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-navigate', (e, url) => {
      if (url !== contents.getURL()) e.preventDefault();
    });
    contents.on('will-redirect', (e) => e.preventDefault());
    contents.on('will-attach-webview', (e) => e.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      openExternalSafe(url);
      return { action: 'deny' };
    });
  });

  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  ses.setDevicePermissionHandler(() => false);
  if (ses.setDisplayMediaRequestHandler) ses.setDisplayMediaRequestHandler((_req, callback) => callback({}));
  ses.on('will-download', (e) => e.preventDefault());
  ses.webRequest.onBeforeRequest((details, callback) => {
    let scheme = '';
    try {
      scheme = new URL(details.url).protocol;
    } catch {
      /* invalid */
    }
    // file: is allowed only for the main process's own reads (protocol handlers), never for pages.
    const fromMain = details.webContentsId === undefined || details.webContentsId === null;
    callback({ cancel: !(ALLOWED_SCHEMES.has(scheme) || (scheme === 'file:' && fromMain)) });
  });
  if (ses.setSpellCheckerEnabled) ses.setSpellCheckerEnabled(false);
}

/** Resolves an app://pdfbot/… URL to a file inside the renderer folder, or null. */
function resolveAppFile(urlStr) {
  let u;
  try {
    u = new URL(urlStr);
  } catch {
    return null;
  }
  if (u.host !== 'pdfbot') return null;
  let rel;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (rel.includes('\0') || rel.includes('\\') || rel.split('/').includes('..')) return null;
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.resolve(RENDERER_DIR, '.' + rel);
  const relative = path.relative(RENDERER_DIR, full);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  return full;
}

/** Links found inside PDFs: only web and mail links, never file:, javascript: or other schemes. */
function safeDocLink(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!['https:', 'http:', 'mailto:'].includes(u.protocol)) return null;
  if (u.username || u.password) return null;
  return u.toString();
}

module.exports = {
  APP_ORIGIN, CSP, SECURITY_HEADERS, RENDERER_DIR, MAX_IMAGE, isTrustedFrame, v, ValidationError, isUncPath,
  isPdf, isPng, isJpeg, isZip, openExternalSafe, hardenApp, resolveAppFile, safeDocLink,
};
