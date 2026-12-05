// Real text editing: removes the glyphs of edited lines from a page's content stream, so the
// old words are gone from the file (not hidden under a white box). Every other glyph keeps its
// exact position: removed glyphs are replaced by an equal TJ displacement.
//
// removeGlyphs(doc, page, rects, PDFLib) → number of glyphs removed for each rect.
// rects are in PDF user space: { x0, y0, x1, y1 }. A glyph is removed when its centre lies in
// a rect. Text inside form XObjects is not touched (the caller covers it instead).

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
const STD_ALIASES = [
  [/^(Arial|Helvetica)(MT)?$/i, 'Helvetica'], [/^(Arial|Helvetica)(MT)?[-,]?Bold(MT)?$/i, 'Helvetica-Bold'],
  [/^(Arial|Helvetica)(MT)?[-,]?(Italic|Oblique)(MT)?$/i, 'Helvetica-Oblique'], [/^(Arial|Helvetica)(MT)?[-,]?Bold(Italic|Oblique)(MT)?$/i, 'Helvetica-BoldOblique'],
  [/^Times(NewRoman(PS)?(MT)?)?([-,]?Roman)?$/i, 'Times-Roman'], [/^Times(NewRoman(PS)?)?[-,]?Bold(MT)?$/i, 'Times-Bold'],
  [/^Times(NewRoman(PS)?)?[-,]?Italic(MT)?$/i, 'Times-Italic'], [/^Times(NewRoman(PS)?)?[-,]?BoldItalic(MT)?$/i, 'Times-BoldItalic'],
  [/^Courier(New(PS)?(MT)?)?$/i, 'Courier'], [/^Courier(New(PS)?)?[-,]?Bold(MT)?$/i, 'Courier-Bold'],
  [/^Courier(New(PS)?)?[-,]?(Italic|Oblique)(MT)?$/i, 'Courier-Oblique'], [/^Courier(New(PS)?)?[-,]?Bold(Italic|Oblique)(MT)?$/i, 'Courier-BoldOblique'],
  [/^Symbol$/i, 'Symbol'], [/^ZapfDingbats$/i, 'ZapfDingbats'],
];

// ------------------------------------------------------------------ bytes <-> latin1 text
function toLatin1(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return s;
}
function fromLatin1(s) {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 0xff;
  return b;
}

// ------------------------------------------------------------------ tokenizer
/**
 * Splits a content stream into operations: { op, args, start, end } where start/end are
 * offsets of the whole operation (first operand … operator) in `src`.
 */
export function parseOps(src) {
  const n = src.length;
  let i = 0;
  const ops = [];
  let args = [];
  let argStart = -1;
  const skipWs = () => {
    for (;;) {
      while (i < n && WS.has(src.charCodeAt(i))) i++;
      if (i < n && src[i] === '%') {
        while (i < n && src[i] !== '\n' && src[i] !== '\r') i++;
        continue;
      }
      return;
    }
  };
  const literal = () => {
    // at '('
    i++;
    let depth = 1;
    let out = '';
    while (i < n) {
      const c = src[i];
      if (c === '\\') {
        const d = src[i + 1];
        i += 2;
        if (d === 'n') out += '\n';
        else if (d === 'r') out += '\r';
        else if (d === 't') out += '\t';
        else if (d === 'b') out += '\b';
        else if (d === 'f') out += '\f';
        else if (d === '\r') {
          if (src[i] === '\n') i++;
        } else if (d === '\n') {
          /* line continuation */
        } else if (d >= '0' && d <= '7') {
          let o = d;
          while (o.length < 3 && src[i] >= '0' && src[i] <= '7') o += src[i++];
          out += String.fromCharCode(parseInt(o, 8) & 0xff);
        } else if (d !== undefined) out += d;
        continue;
      }
      if (c === '(') depth++;
      else if (c === ')' && --depth === 0) {
        i++;
        break;
      }
      out += c;
      i++;
    }
    return { t: 'str', v: out };
  };
  const hex = () => {
    // at '<' (not '<<')
    i++;
    let h = '';
    while (i < n && src[i] !== '>') {
      if (/[0-9a-f]/i.test(src[i])) h += src[i];
      i++;
    }
    i++;
    if (h.length % 2) h += '0';
    let out = '';
    for (let k = 0; k < h.length; k += 2) out += String.fromCharCode(parseInt(h.substr(k, 2), 16));
    return { t: 'str', v: out };
  };
  const regular = () => {
    const s = i;
    while (i < n && !WS.has(src.charCodeAt(i)) && !DELIM.has(src.charCodeAt(i))) i++;
    return src.slice(s, i);
  };
  const value = () => {
    skipWs();
    const c = src[i];
    if (c === '(') return literal();
    if (c === '<' && src[i + 1] === '<') {
      i += 2;
      const d = {};
      for (;;) {
        skipWs();
        if (i >= n) break;
        if (src[i] === '>' && src[i + 1] === '>') {
          i += 2;
          break;
        }
        const k = value();
        const v = value();
        if (k && k.t === 'name') d[k.v] = v;
      }
      return { t: 'dict', v: d };
    }
    if (c === '<') return hex();
    if (c === '[') {
      i++;
      const a = [];
      for (;;) {
        skipWs();
        if (i >= n) break;
        if (src[i] === ']') {
          i++;
          break;
        }
        a.push(value());
      }
      return { t: 'arr', v: a };
    }
    if (c === '/') {
      i++;
      return { t: 'name', v: regular() };
    }
    if (c === ')' || c === '>' || c === ']' || c === '}' || c === '{') {
      i++;
      return { t: 'junk' };
    }
    const w = regular();
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(w)) return { t: 'num', v: parseFloat(w) };
    if (w === 'true' || w === 'false') return { t: 'bool', v: w === 'true' };
    if (w === 'null') return { t: 'null' };
    return { t: 'op', v: w };
  };
  for (;;) {
    skipWs();
    if (i >= n) break;
    const s = i;
    const v = value();
    if (i === s) {
      i++; // never stall on unexpected bytes
      continue;
    }
    if (v.t !== 'op') {
      if (argStart < 0) argStart = s;
      args.push(v);
      continue;
    }
    const start = argStart < 0 ? s : argStart;
    if (v.v === 'BI') {
      // Inline image: skip its dictionary and binary data up to "EI".
      const id = src.indexOf('ID', i);
      let j = id < 0 ? n : id + 3;
      for (;;) {
        const e = src.indexOf('EI', j);
        if (e < 0) {
          j = n;
          break;
        }
        const before = src.charCodeAt(e - 1);
        const after = src.charCodeAt(e + 2);
        if (WS.has(before) && (e + 2 >= n || WS.has(after))) {
          j = e + 2;
          break;
        }
        j = e + 2;
      }
      i = j;
      ops.push({ op: 'BI', args: [], start, end: i });
    } else ops.push({ op: v.v, args, start, end: i });
    args = [];
    argStart = -1;
  }
  return ops;
}

// ------------------------------------------------------------------ matrices
const mul = (a, b) => [
  a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// ------------------------------------------------------------------ fonts
function fontInfo(fontDict, ctx, PDFLib) {
  const { PDFName, PDFArray, PDFNumber, PDFDict, StandardFontEmbedder } = PDFLib;
  const look = (o) => ctx.lookup(o);
  const get = (d, k) => (d ? look(d.get(PDFName.of(k))) : undefined);
  const num = (o) => (o instanceof PDFNumber ? o.asNumber() : undefined);
  const name = (o) => (o && o.asString ? o.asString().replace(/^\//, '') : undefined);
  const subtype = name(get(fontDict, 'Subtype'));
  if (subtype === 'Type0') {
    const enc = name(get(fontDict, 'Encoding'));
    if (!enc || !/^(Identity-H|.*UCS2-H|.*UTF16-H)$/.test(enc)) return null; // vertical / variable-length CMaps: leave alone
    const desc = look(get(fontDict, 'DescendantFonts')?.get?.(0));
    const dw = num(get(desc, 'DW')) ?? 1000;
    const widths = new Map();
    const W = get(desc, 'W');
    if (W instanceof PDFArray) {
      const a = W.asArray().map(look);
      for (let k = 0; k < a.length;) {
        const first = num(a[k]);
        const next = a[k + 1];
        if (next instanceof PDFArray) {
          next.asArray().map(look).forEach((w, j) => widths.set(first + j, num(w) ?? dw));
          k += 2;
        } else {
          const last = num(next);
          const w = num(a[k + 2]) ?? dw;
          for (let c = first; c <= last && c - first < 65536; c++) widths.set(c, w);
          k += 3;
        }
      }
    }
    return { bytes: 2, scale: 0.001, width: (c) => widths.get(c) ?? dw };
  }
  let scale = 0.001;
  if (subtype === 'Type3') {
    const fm = get(fontDict, 'FontMatrix');
    scale = fm instanceof PDFArray ? num(look(fm.get(0))) ?? 0.001 : 0.001;
  }
  const W = get(fontDict, 'Widths');
  const first = num(get(fontDict, 'FirstChar')) ?? 0;
  const fd = get(fontDict, 'FontDescriptor');
  const missing = fd instanceof PDFDict ? num(get(fd, 'MissingWidth')) ?? 0 : 0;
  if (W instanceof PDFArray) {
    const ws = W.asArray().map((w) => num(look(w)) ?? missing);
    return { bytes: 1, scale, width: (c) => (c >= first && c - first < ws.length ? ws[c - first] : missing) };
  }
  // Standard 14 font without a Widths array: use the built-in metrics.
  const base = (name(get(fontDict, 'BaseFont')) || '').replace(/^[A-Z]{6}\+/, '');
  const std = STD_ALIASES.find(([re]) => re.test(base))?.[1];
  if (!std || !StandardFontEmbedder) return null;
  let emb;
  try {
    emb = StandardFontEmbedder.for(std);
  } catch {
    return null;
  }
  const cache = new Map();
  return {
    bytes: 1,
    scale: 0.001,
    width: (c) => {
      if (!cache.has(c)) {
        let w = 500;
        try {
          w = emb.widthOfTextAtSize(String.fromCharCode(c), 1000);
        } catch {
          /* not in the font's encoding */
        }
        cache.set(c, w);
      }
      return cache.get(c);
    },
  };
}

// ------------------------------------------------------------------ writer helpers
const fmt = (x) => {
  const r = Math.round(x * 1000) / 1000;
  return Object.is(r, -0) ? '0' : String(r);
};
const hexOf = (s) => {
  let h = '<';
  for (let k = 0; k < s.length; k++) h += s.charCodeAt(k).toString(16).padStart(2, '0');
  return `${h}>`;
};

// ------------------------------------------------------------------ main
function contentStreams(page, PDFLib) {
  const { PDFArray, PDFRef, PDFName } = PDFLib;
  const ctx = page.doc.context;
  const c = page.node.get(PDFName.of('Contents'));
  if (!c) return [];
  const list = c instanceof PDFArray ? c.asArray() : [c];
  return list.map((r) => (r instanceof PDFRef ? ctx.lookup(r) : r)).filter(Boolean);
}

function streamText(stream, PDFLib) {
  const { PDFRawStream, decodePDFRawStream } = PDFLib;
  if (stream instanceof PDFRawStream) return toLatin1(decodePDFRawStream(stream).decode());
  if (typeof stream.getUnencodedContents === 'function') return toLatin1(stream.getUnencodedContents());
  if (typeof stream.getContents === 'function') return toLatin1(stream.getContents());
  return null;
}

export function removeGlyphs(pdfDoc, page, rects, PDFLib) {
  const counts = rects.map(() => 0);
  if (!rects.length) return counts;
  const { PDFName, PDFDict } = PDFLib;
  const ctx = pdfDoc.context;
  const streams = contentStreams(page, PDFLib);
  if (!streams.length) return counts;
  const parts = [];
  for (const s of streams) {
    const t = streamText(s, PDFLib);
    if (t === null) return counts; // unknown stream type: leave the page alone
    parts.push(t);
  }
  const src = parts.join('\n');
  const ops = parseOps(src);

  // Font resources (inherited from the page tree when needed).
  let resources;
  try {
    resources = page.node.Resources();
  } catch {
    resources = undefined;
  }
  const fontsDict = resources instanceof PDFDict ? ctx.lookup(resources.get(PDFName.of('Font'))) : undefined;
  const fontCache = new Map();
  const font = (key) => {
    if (!fontCache.has(key)) {
      let info = null;
      const d = fontsDict instanceof PDFDict ? ctx.lookup(fontsDict.get(PDFName.of(key))) : undefined;
      if (d instanceof PDFDict) {
        try {
          info = fontInfo(d, ctx, PDFLib);
        } catch {
          info = null;
        }
      }
      fontCache.set(key, info);
    }
    return fontCache.get(key);
  };

  const hitRect = (x, y) => rects.findIndex((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);

  let ctm = [1, 0, 0, 1, 0, 0];
  const gstack = [];
  const ts = { Tc: 0, Tw: 0, Th: 1, TL: 0, font: null, size: 0, rise: 0 };
  const tstack = [];
  let tm = [1, 0, 0, 1, 0, 0];
  let tlm = [1, 0, 0, 1, 0, 0];
  const edits = []; // { start, end, text }

  const nextLine = () => {
    tlm = mul([1, 0, 0, 1, 0, -ts.TL], tlm);
    tm = tlm.slice();
  };

  /** Walks one show-text operand list; returns replacement TJ text or null if unchanged. */
  const show = (items) => {
    const f = ts.font ? font(ts.font) : null;
    const size = ts.size;
    const th = ts.Th;
    if (!f || !size || !th) {
      // Can't measure: we can't keep positions exact, so leave the text (it gets covered).
      return null;
    }
    const out = [];
    let pendingNum = 0; // TJ units, positive moves left
    let run = '';
    let changed = false;
    const flushRun = () => {
      if (run) {
        if (pendingNum) out.push(fmt(pendingNum));
        pendingNum = 0;
        out.push(hexOf(run));
        run = '';
      }
    };
    for (const it of items) {
      if (it.t === 'num') {
        flushRun();
        pendingNum += it.v;
        tm = mul([1, 0, 0, 1, (-it.v / 1000) * size * th, 0], tm);
        continue;
      }
      if (it.t !== 'str') continue;
      const s = it.v;
      for (let k = 0; k + f.bytes <= s.length; k += f.bytes) {
        const code = f.bytes === 2 ? (s.charCodeAt(k) << 8) | s.charCodeAt(k + 1) : s.charCodeAt(k);
        const w0 = f.width(code) * f.scale;
        const tx = (w0 * size + ts.Tc + (f.bytes === 1 && code === 32 ? ts.Tw : 0)) * th;
        // Centre of the glyph box in text space: half its advance, ~0.3 em above the baseline.
        const [gx, gy] = apply(mul(tm, ctm), (w0 * size * th) / 2, ts.rise + 0.3 * size);
        const hit = hitRect(gx, gy);
        if (hit >= 0) {
          counts[hit]++;
          changed = true;
          if (run) flushRun();
          pendingNum -= (tx * 1000) / (size * th);
        } else {
          run += s.slice(k, k + f.bytes);
        }
        tm = mul([1, 0, 0, 1, tx, 0], tm);
      }
    }
    flushRun();
    if (!changed) return null;
    if (pendingNum) out.push(fmt(pendingNum));
    return out.length ? `[${out.join(' ')}] TJ` : '';
  };

  for (const o of ops) {
    const a = o.args;
    const n = (k) => (a[k] && a[k].t === 'num' ? a[k].v : 0);
    switch (o.op) {
      case 'q':
        gstack.push(ctm.slice());
        tstack.push({ ...ts });
        break;
      case 'Q':
        if (gstack.length) ctm = gstack.pop();
        if (tstack.length) Object.assign(ts, tstack.pop());
        break;
      case 'cm':
        ctm = mul([n(0), n(1), n(2), n(3), n(4), n(5)], ctm);
        break;
      case 'BT':
        tm = [1, 0, 0, 1, 0, 0];
        tlm = [1, 0, 0, 1, 0, 0];
        break;
      case 'Tc':
        ts.Tc = n(0);
        break;
      case 'Tw':
        ts.Tw = n(0);
        break;
      case 'Tz':
        ts.Th = n(0) / 100;
        break;
      case 'TL':
        ts.TL = n(0);
        break;
      case 'Ts':
        ts.rise = n(0);
        break;
      case 'Tf':
        ts.font = a[0] && a[0].t === 'name' ? a[0].v : null;
        ts.size = n(1);
        break;
      case 'Td':
        tlm = mul([1, 0, 0, 1, n(0), n(1)], tlm);
        tm = tlm.slice();
        break;
      case 'TD':
        ts.TL = -n(1);
        tlm = mul([1, 0, 0, 1, n(0), n(1)], tlm);
        tm = tlm.slice();
        break;
      case 'Tm':
        tlm = [n(0), n(1), n(2), n(3), n(4), n(5)];
        tm = tlm.slice();
        break;
      case 'T*':
        nextLine();
        break;
      case 'Tj': {
        const r = show(a[0] ? [a[0]] : []);
        if (r !== null) edits.push({ start: o.start, end: o.end, text: r });
        break;
      }
      case 'TJ': {
        const r = show(a[0] && a[0].t === 'arr' ? a[0].v : []);
        if (r !== null) edits.push({ start: o.start, end: o.end, text: r });
        break;
      }
      case "'": {
        nextLine();
        const r = show(a[0] ? [a[0]] : []);
        if (r !== null) edits.push({ start: o.start, end: o.end, text: `T* ${r}` });
        break;
      }
      case '"': {
        ts.Tw = n(0);
        ts.Tc = n(1);
        nextLine();
        const r = show(a[2] ? [a[2]] : []);
        if (r !== null) edits.push({ start: o.start, end: o.end, text: `${fmt(n(0))} Tw ${fmt(n(1))} Tc T* ${r}` });
        break;
      }
      default:
        break;
    }
  }
  if (!edits.length) return counts;

  // Rebuild the content: untouched bytes are copied verbatim.
  let res = '';
  let at = 0;
  for (const e of edits) {
    res += src.slice(at, e.start) + e.text;
    at = e.end;
  }
  res += src.slice(at);
  const stream = ctx.flateStream(fromLatin1(res));
  const ref = ctx.register(stream);
  page.node.set(PDFName.of('Contents'), ref);
  return counts;
}
