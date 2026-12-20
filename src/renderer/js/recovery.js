// Autosave for crash recovery. Every 30 seconds, documents with unsaved changes are written to
// the recovery folder (their original files once, then the edits). Saving or closing a document
// removes its copy, and a normal exit empties the folder. After a crash, the next start offers
// to bring the documents back with all their edits.
import { api, toast, confirmBox, plural } from './util.js';
import { DocModel } from './model.js';
import { loadPdf, outline } from './engine.js';
import { session, addDoc, askPassword } from './docs.js';

const INTERVAL = 30000;
const written = new Map(); // doc key → signature of what was last written
const sent = new Map(); // doc key → ids of files already written

const signature = (doc) => `${doc.stateId}/${doc.savedStateId}/${doc.ocr.size}/${doc.ocrRev || 0}/${doc.name}/${doc.fileId}`;

/** What is needed to rebuild a document, minus passwords (never written to disk). */
function serialize(doc) {
  const state = doc.snapshot();
  if (state.security) state.security = null;
  return JSON.stringify({
    v: 1,
    savedAt: Date.now(),
    name: doc.name,
    fileId: doc.fileId,
    readOnly: doc.readOnly,
    pages: doc.pages.length,
    baseSrc: doc.baseSrc,
    hadPassword: !!doc.security,
    sources: [...doc.sources.entries()].map(([id, s]) => ({ id, name: s.name || '' })),
    assets: [...doc.assets.entries()].map(([id, a]) => ({ id, type: a.type, w: a.w, h: a.h })),
    ocr: [...doc.ocr.entries()],
    state,
  });
}

async function writeDoc(doc) {
  const have = sent.get(doc.key) || new Set();
  const blobs = [];
  for (const [id, s] of doc.sources) if (!have.has(id)) blobs.push({ id, bytes: s.bytes });
  for (const [id, a] of doc.assets) if (!have.has(id)) blobs.push({ id, bytes: a.bytes });
  const keep = [...doc.sources.keys(), ...doc.assets.keys()];
  await api.recoveryPut(doc.key, serialize(doc), blobs, keep);
  sent.set(doc.key, new Set(keep));
}

async function drop(key) {
  written.delete(key);
  sent.delete(key);
  await api.recoveryDrop(key).catch(() => {});
}

let running = false;
export async function autosave() {
  if (running) return;
  running = true;
  try {
    for (const doc of session.docs) {
      if (!doc.dirty) {
        if (written.has(doc.key)) await drop(doc.key);
        continue;
      }
      const sig = signature(doc);
      if (written.get(doc.key) === sig) continue;
      try {
        await writeDoc(doc);
        written.set(doc.key, sig);
      } catch (e) {
        console.warn('autosave failed', e);
      }
    }
    for (const key of [...written.keys()]) if (!session.docs.some((d) => d.key === key)) await drop(key);
  } finally {
    running = false;
  }
}

export function startAutosave() {
  setInterval(autosave, INTERVAL);
}

/** Rebuilds a document from its recovery copy. */
async function restore(key) {
  const { state, blobs } = await api.recoveryLoad(key);
  const st = JSON.parse(state);
  const files = new Map(blobs.map((b) => [b.id, b.bytes]));
  const doc = new DocModel({ name: st.name, fileId: st.fileId, readOnly: !!st.readOnly });
  for (const s of st.sources) {
    const bytes = files.get(s.id);
    if (!bytes) throw new Error('a file is missing from the recovery copy');
    const { pdf, password } = await loadPdf(bytes, { askPassword: (wrong) => askPassword(s.name || st.name, wrong) });
    doc.sources.set(s.id, { bytes, password, name: s.name, pdf });
  }
  doc.baseSrc = st.baseSrc;
  for (const a of st.assets) {
    const bytes = files.get(a.id);
    if (!bytes) continue;
    doc.assets.set(a.id, { bytes, type: a.type, w: a.w, h: a.h, url: URL.createObjectURL(new Blob([bytes], { type: a.type === 'png' ? 'image/png' : 'image/jpeg' })) });
  }
  doc.restore(st.state);
  doc.ocr = new Map(st.ocr || []);
  const base = doc.sources.get(doc.baseSrc);
  if (base?.pdf) doc.originalOutline = await outline(base.pdf).catch(() => []);
  doc.markUnsaved();
  addDoc(doc);
  return { doc, hadPassword: st.hadPassword };
}

/** At start-up: offers to bring back documents from a session that ended without saving. */
export async function offerRecovery(show) {
  let list = [];
  try {
    list = await api.recoveryList();
  } catch {
    return;
  }
  if (!list.length) return;
  const names = list.slice(0, 3).map((r) => `“${r.name}”`).join(', ') + (list.length > 3 ? ` and ${list.length - 3} more` : '');
  const ok = await confirmBox({
    title: 'Recover unsaved work?',
    message: `BoniPDF closed before ${plural(list.length, 'document')} ${list.length === 1 ? 'was' : 'were'} saved: ${names}. Bring ${list.length === 1 ? 'it' : 'them'} back with all changes?`,
    ok: 'Recover',
    cancel: 'Discard',
  });
  if (!ok) {
    await api.recoveryClear().catch(() => {});
    return;
  }
  let last = null;
  let lostPasswords = false;
  for (const r of list) {
    try {
      const { doc, hadPassword } = await restore(r.key);
      lostPasswords ||= hadPassword;
      last = doc;
      await api.recoveryDrop(r.key).catch(() => {});
    } catch (e) {
      if (e.cancelled) continue;
      toast(`Couldn't recover ${r.name}: ${e.message || e}`);
    }
  }
  if (last) {
    show(last);
    toast(lostPasswords ? 'Recovered. Passwords are not kept in recovery copies — set the password again before saving.' : 'Recovered your unsaved work. Save it to keep it.', { ms: 8000 });
  }
}
