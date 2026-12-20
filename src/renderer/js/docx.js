// "Save as Word": turns the text of the document into an editable .docx file.
// Lines are grouped into paragraphs (sizes, bold and italic are kept); pages without any
// text (scans that were not recognized) come across as pictures. No dependencies: the
// .docx (a ZIP of XML files) is written here. Runs in the window and in the unit tests.

const EMU = 12700; // per point
const TWIP = 20; // per point

const xml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '');

/**
 * Groups text lines of one page into paragraphs.
 * lines: [{ str, x, y, w, h, base, size, bold, italic, par? }] in page space (y down).
 */
export function toParagraphs(lines) {
  const sorted = lines.filter((l) => l.str && l.str.trim()).slice().sort((a, b) => a.base - b.base || a.x - b.x);
  const paras = [];
  let cur = null;
  for (const l of sorted) {
    const prev = cur && cur.lines[cur.lines.length - 1];
    const same = prev
      && (l.par === undefined || prev.par === undefined || l.par === prev.par)
      && Math.abs(l.size - prev.size) < prev.size * 0.15
      && l.base - prev.base > prev.size * 0.5
      && l.base - prev.base < prev.size * 1.75
      && Math.abs(l.x - cur.x) < prev.size * 3
      && !(/[.:!?]["')\]]?$/.test(prev.str.trim()) && prev.x + prev.w < cur.right - prev.size * 4);
    if (same) {
      cur.lines.push(l);
      cur.right = Math.max(cur.right, l.x + l.w);
    } else {
      cur = { x: l.x, right: l.x + l.w, lines: [l] };
      paras.push(cur);
    }
  }
  return paras.map((p) => {
    let text = '';
    for (const l of p.lines) {
      const s = l.str.trim();
      if (!text) text = s;
      else if (/[A-Za-zÀ-ÿА-яЁёІіЇїЄєҐґ]-$/.test(text) && /^[a-zà-ÿа-яёіїєґ]/.test(s)) text = text.slice(0, -1) + s;
      else text += ` ${s}`;
    }
    const weight = (k) => p.lines.filter((l) => l[k]).reduce((n, l) => n + l.str.length, 0) * 2 > text.length;
    const size = p.lines.reduce((n, l) => n + l.size, 0) / p.lines.length;
    return { text, size: Math.round(size * 2) / 2, bold: weight('bold'), italic: weight('italic'), top: p.lines[0].y };
  });
}

function runXml(text, { size, bold, italic }) {
  const pr = `${bold ? '<w:b/>' : ''}${italic ? '<w:i/>' : ''}<w:sz w:val="${Math.max(2, Math.round(size * 2))}"/><w:szCs w:val="${Math.max(2, Math.round(size * 2))}"/>`;
  return text.split('\n').map((t, i) => `${i ? '<w:r><w:br/></w:r>' : ''}<w:r><w:rPr>${pr}</w:rPr><w:t xml:space="preserve">${xml(t)}</w:t></w:r>`).join('');
}

function paraXml(p, body) {
  const heading = p.size >= body * 1.3 && p.text.length < 200;
  const spacing = `<w:spacing w:before="${heading ? 240 : 0}" w:after="${heading ? 120 : 160}"/>`;
  return `<w:p><w:pPr>${heading ? '<w:keepNext/>' : ''}${spacing}</w:pPr>${runXml(p.text, p)}</w:p>`;
}

function imageXml(rid, n, w, h) {
  const cx = Math.round(w * EMU);
  const cy = Math.round(h * EMU);
  return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Page ${n}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="page${n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

/**
 * pages: [{ w, h, paragraphs: [{ text, size, bold, italic }], image?: { bytes, type: 'png'|'jpg' } }]
 * Returns the .docx bytes.
 */
export async function buildDocx(pages, { title = '' } = {}) {
  const first = pages[0] || { w: 595.28, h: 841.89 };
  const margin = 54; // 0.75 inch
  const areaW = first.w - margin * 2;
  const areaH = first.h - margin * 2 - 12;
  const sizes = pages.flatMap((p) => p.paragraphs.flatMap((q) => Array(Math.max(1, Math.round(q.text.length / 40))).fill(q.size))).sort((a, b) => a - b);
  const body = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 11;
  const media = [];
  const parts = [];
  pages.forEach((p, i) => {
    if (i) parts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    for (const q of p.paragraphs) parts.push(paraXml(q, body));
    if (p.image) {
      const n = media.length + 1;
      media.push({ name: `media/page${n}.${p.image.type === 'png' ? 'png' : 'jpeg'}`, bytes: p.image.bytes });
      const k = Math.min(areaW / p.w, areaH / p.h);
      parts.push(imageXml(`rIdImg${n}`, n, p.w * k, p.h * k));
    }
    if (!p.paragraphs.length && !p.image) parts.push('<w:p/>');
  });
  const sect = `<w:sectPr><w:pgSz w:w="${Math.round(first.w * TWIP)}" w:h="${Math.round(first.h * TWIP)}"${first.w > first.h ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${margin * TWIP}" w:right="${margin * TWIP}" w:bottom="${margin * TWIP}" w:left="${margin * TWIP}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`;
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${ns}><w:body>${parts.join('')}${sect}</w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Calibri" w:cs="Calibri"/><w:sz w:val="${Math.round(body * 2)}"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style></w:styles>`;
  const imgTypes = [...new Set(media.map((m) => m.name.split('.').pop()))].map((e) => `<Default Extension="${e}" ContentType="image/${e}"/>`).join('');
  const files = [
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${imgTypes}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`],
    ['docProps/core.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title><dc:creator>BoniPDF</dc:creator></cp:coreProperties>`],
    ['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${media.map((m, i) => `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${m.name}"/>`).join('')}</Relationships>`],
    ['word/document.xml', document],
    ['word/styles.xml', styles],
  ];
  const enc = new TextEncoder();
  return zip([...files.map(([name, s]) => ({ name, bytes: enc.encode(s), deflate: true })), ...media.map((m) => ({ name: `word/${m.name}`, bytes: m.bytes, deflate: false }))]);
}

// ------------------------------------------------------------------ ZIP writer
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes) {
  if (typeof CompressionStream !== 'function') return null;
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** files: [{ name, bytes, deflate }] → ZIP bytes. */
export async function zip(files) {
  const enc = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.bytes);
    const packed = f.deflate ? await deflateRaw(f.bytes) : null;
    const method = packed ? 8 : 0;
    const data = packed || f.bytes;
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(6, 0x0800, true); // UTF-8 names
    head.setUint16(8, method, true);
    head.setUint16(10, 0, true);
    head.setUint16(12, 0x21, true); // 1980-01-01
    head.setUint32(14, crc, true);
    head.setUint32(18, data.length, true);
    head.setUint32(22, f.bytes.length, true);
    head.setUint16(26, name.length, true);
    head.setUint16(28, 0, true);
    chunks.push(new Uint8Array(head.buffer), name, data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, method, true);
    cd.setUint16(12, 0, true);
    cd.setUint16(14, 0x21, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, f.bytes.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  const all = [...chunks, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of all) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
