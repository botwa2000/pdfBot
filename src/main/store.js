'use strict';
// Small JSON store for settings, recent documents and saved signatures.
// Written atomically (temp file + rename) so a crash never leaves it half-written.
const fs = require('fs');
const path = require('path');

const MAX_RECENT = 300;

class Store {
  constructor(file) {
    this.file = file;
    this.data = { settings: {}, recent: [], signatures: [], nextId: 1 };
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw === 'object') {
        this.data.settings = raw.settings && typeof raw.settings === 'object' ? raw.settings : {};
        this.data.recent = Array.isArray(raw.recent) ? raw.recent.filter((r) => r && Number.isSafeInteger(r.id) && typeof r.path === 'string') : [];
        this.data.signatures = Array.isArray(raw.signatures) ? raw.signatures.filter((s) => typeof s === 'string') : [];
        this.data.nextId = Number.isSafeInteger(raw.nextId) ? raw.nextId : 1;
        for (const r of this.data.recent) this.data.nextId = Math.max(this.data.nextId, r.id + 1);
      }
    } catch {
      /* first run or unreadable: start empty */
    }
    this.timer = null;
  }

  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 150);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const tmp = `${this.file}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
      fs.renameSync(tmp, this.file);
    } catch (e) {
      console.error('could not save settings', e.message);
    }
  }

  get settings() {
    return this.data.settings;
  }

  setSettings(patch) {
    Object.assign(this.data.settings, patch);
    this.save();
  }

  // ---------- recent documents ----------
  recent() {
    return this.data.recent;
  }

  recentById(id) {
    return this.data.recent.find((r) => r.id === id) || null;
  }

  /** Adds (or refreshes) a document in the recent list and returns its entry. */
  touch(file, extra = {}) {
    const key = norm(file);
    let r = this.data.recent.find((x) => norm(x.path) === key);
    if (!r) {
      r = { id: this.data.nextId++, path: file, fav: false, pages: 0 };
      this.data.recent.unshift(r);
    } else {
      this.data.recent.splice(this.data.recent.indexOf(r), 1);
      this.data.recent.unshift(r);
    }
    r.path = file;
    r.name = path.basename(file);
    r.opened = new Date().toISOString();
    Object.assign(r, extra);
    // Keep favorites; drop the oldest non-favorites beyond the limit.
    while (this.data.recent.length > MAX_RECENT) {
      const idx = this.data.recent.map((x) => x.fav).lastIndexOf(false);
      if (idx < 0) break;
      this.data.recent.splice(idx, 1);
    }
    this.save();
    return r;
  }

  updateRecent(id, patch) {
    const r = this.recentById(id);
    if (!r) return null;
    Object.assign(r, patch);
    this.save();
    return r;
  }

  removeRecent(ids) {
    const set = new Set(ids);
    const removed = this.data.recent.filter((r) => set.has(r.id));
    this.data.recent = this.data.recent.filter((r) => !set.has(r.id));
    this.save();
    return removed;
  }

  // ---------- signatures ----------
  signatures() {
    return this.data.signatures.slice();
  }

  addSignature(dataUrl) {
    this.data.signatures = [dataUrl, ...this.data.signatures.filter((s) => s !== dataUrl)].slice(0, 8);
    this.save();
    return this.signatures();
  }

  removeSignature(i) {
    this.data.signatures.splice(i, 1);
    this.save();
    return this.signatures();
  }
}

function norm(p) {
  return process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p);
}

module.exports = { Store };
