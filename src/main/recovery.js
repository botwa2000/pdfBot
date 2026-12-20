'use strict';
// Crash recovery: the window regularly writes unsaved documents here (their original files once,
// then the edits as JSON). After a normal exit the folder is emptied; if BoniPDF crashed or Windows
// shut down, the next start offers to bring the documents back.
const fs = require('fs');
const path = require('path');

const KEY = /^[a-z0-9]{1,40}$/;
const MAX_STATE = 256 * 1024 * 1024;
const MAX_BLOB = 2 * 1024 * 1024 * 1024 - 1;

class Recovery {
  constructor(dir) {
    this.dir = dir;
  }

  folder(key) {
    if (typeof key !== 'string' || !KEY.test(key)) throw new TypeError('bad recovery key');
    return path.join(this.dir, key);
  }

  /** state: JSON text; blobs: [{ id, bytes }] written once (they never change); keep: ids still used. */
  put(key, state, blobs, keep) {
    const dir = this.folder(key);
    if (typeof state !== 'string' || state.length > MAX_STATE) throw new TypeError('bad recovery state');
    if (!Array.isArray(blobs) || blobs.length > 5000 || !Array.isArray(keep) || keep.length > 5000) throw new TypeError('bad recovery blobs');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const b of blobs) {
      if (!b || typeof b.id !== 'string' || !KEY.test(b.id) || !(b.bytes instanceof Uint8Array) || b.bytes.length > MAX_BLOB) throw new TypeError('bad recovery blob');
      const file = path.join(dir, `${b.id}.bin`);
      if (!fs.existsSync(file)) write(file, b.bytes);
    }
    write(path.join(dir, 'state.json'), Buffer.from(state, 'utf8'));
    const wanted = new Set(keep.filter((k) => typeof k === 'string' && KEY.test(k)).map((k) => `${k}.bin`));
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.bin') && !wanted.has(f)) fs.rmSync(path.join(dir, f), { force: true });
    return true;
  }

  drop(key) {
    fs.rmSync(this.folder(key), { recursive: true, force: true });
    return true;
  }

  /** Documents waiting to be recovered: [{ key, name, savedAt, pages }]. */
  list() {
    let names = [];
    try {
      names = fs.readdirSync(this.dir).filter((n) => KEY.test(n));
    } catch {
      return [];
    }
    const out = [];
    for (const key of names) {
      try {
        const st = JSON.parse(fs.readFileSync(path.join(this.dir, key, 'state.json'), 'utf8'));
        out.push({ key, name: String(st.name || 'Untitled.pdf').slice(0, 260), savedAt: Number(st.savedAt) || 0, pages: Number(st.pages) || 0 });
      } catch {
        // Half-written or damaged: nothing usable.
        fs.rmSync(path.join(this.dir, key), { recursive: true, force: true });
      }
    }
    return out.sort((a, b) => b.savedAt - a.savedAt);
  }

  load(key) {
    const dir = this.folder(key);
    const state = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
    const blobs = fs.readdirSync(dir).filter((f) => f.endsWith('.bin')).map((f) => ({ id: f.slice(0, -4), bytes: new Uint8Array(fs.readFileSync(path.join(dir, f))) }));
    return { state, blobs };
  }

  clear() {
    fs.rmSync(this.dir, { recursive: true, force: true });
    return true;
  }
}

function write(file, bytes) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, bytes, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = { Recovery };
