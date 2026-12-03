import zlib from 'node:zlib';

/**
 * Phase 42: text out of knowledge files, with no outside service. DOCX is a zip of XML (read with zlib). PDF: the text drawn by ordinary
 * text PDFs (compressed or not); scanned PDFs and PDFs whose fonts use custom glyph codes have no readable text, and are reported as such
 * rather than stored as gibberish. Web pages: the visible text.
 */
export class DocError extends Error {}
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const decodeEntities = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m);

/** The files inside a zip (only what we ask for). */
function unzip(buf: Buffer, want: (name: string) => boolean): Map<string, Buffer> {
  let eocd = -1; for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new DocError('This is not a Word (.docx) file.');
  const count = buf.readUInt16LE(eocd + 10); let p = buf.readUInt32LE(eocd + 16); const out = new Map<string, Buffer>();
  for (let k = 0; k < count && p + 46 <= buf.length; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10); const csize = buf.readUInt32LE(p + 20); const nlen = buf.readUInt16LE(p + 28); const elen = buf.readUInt16LE(p + 30); const clen = buf.readUInt16LE(p + 32); const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nlen).toString('utf8'); p += 46 + nlen + elen + clen;
    if (!want(name) || buf.readUInt32LE(off) !== 0x04034b50) continue;
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28); const data = buf.subarray(start, start + csize);
    if (data.length > 20 * 1024 * 1024) throw new DocError('The file is too large.');
    out.set(name, method === 0 ? data : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: 50 * 1024 * 1024 }) : Buffer.alloc(0));
  }
  return out;
}
export function docxText(buf: Buffer): string {
  const files = unzip(buf, (n) => n === 'word/document.xml');
  const xml = files.get('word/document.xml')?.toString('utf8'); if (!xml) throw new DocError('This is not a Word (.docx) file.');
  return decodeEntities(xml.replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '')).replace(/[ \t]+\n/g, '\n').trim();
}

function pdfString(s: string, i: number): [string, number] {          // a (literal) string starting at s[i] === '('
  let depth = 1; let out = ''; i++;
  while (i < s.length && depth > 0) {
    const ch = s[i]!;
    if (ch === '\\') { const n = s[i + 1]!; const map: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '', f: '', '(': '(', ')': ')', '\\': '\\' };
      if (/[0-7]/.test(n)) { const m = /^[0-7]{1,3}/.exec(s.slice(i + 1))![0]; out += String.fromCharCode(parseInt(m, 8)); i += 1 + m.length; continue; }
      out += map[n] ?? n; i += 2; continue; }
    if (ch === '(') depth++; else if (ch === ')') { depth--; if (!depth) break; }
    out += ch; i++;
  }
  return [out, i + 1];
}
const hexString = (h: string) => { const x = h.replace(/\s/g, ''); const b = Buffer.from(x.length % 2 ? `${x}0` : x, 'hex'); return x.length >= 4 && b.length % 2 === 0 && b.every((v, k) => k % 2 === 1 || v === 0) ? b.swap16().toString('utf16le') : b.toString('latin1'); };
function contentText(s: string): string {
  let out = ''; let i = 0; const parts: string[] = [];
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === '(') { const [str, j] = pdfString(s, i); parts.push(str); i = j; continue; }
    if (ch === '<' && s[i + 1] !== '<') { const j = s.indexOf('>', i); parts.push(hexString(s.slice(i + 1, j))); i = j + 1; continue; }
    if (ch === '[') { i++; continue; }
    if (ch === ']') { i++; continue; }
    const m = /^(Tj|TJ|'|"|T\*|Td|TD|ET|Tm)\b/.exec(s.slice(i, i + 3));
    if (m) { const op = m[1]!; if (op === 'Tj' || op === 'TJ' || op === "'" || op === '"') { out += parts.join(''); if (op !== 'Tj' && op !== 'TJ') out += '\n'; }
      else if (op === 'T*' || op === 'ET' || op === 'Td' || op === 'TD' || op === 'Tm') { if (!out.endsWith('\n')) out += op === 'Td' || op === 'Tm' ? ' ' : '\n'; }
      parts.length = 0; i += op.length; continue; }
    if (/\s|\d|-|\./.test(ch)) { i++; continue; }
    const w = /^[A-Za-z*]+/.exec(s.slice(i)); i += w ? w[0].length : 1;
  }
  return out;
}
export function pdfText(buf: Buffer): string {
  if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') throw new DocError('This is not a PDF file.');
  const raw = buf.toString('latin1'); let text = ''; let at = 0;
  for (;;) {
    const st = raw.indexOf('stream', at); if (st < 0) break;
    const dictStart = raw.lastIndexOf('<<', st); const dict = raw.slice(dictStart, st);
    let ds = st + 6; if (raw[ds] === '\r') ds++; if (raw[ds] === '\n') ds++;
    const en = raw.indexOf('endstream', ds); if (en < 0) break; at = en + 9;
    if (/\/(Subtype\s*\/(Image|XML)|Type\s*\/(XObject|Metadata|XRef|ObjStm)|Length1|FontFile)/.test(dict)) continue;
    let data = buf.subarray(ds, en);
    if (/\/Filter\s*\/FlateDecode|\/Filter\s*\[\s*\/FlateDecode\s*\]/.test(dict)) { try { data = zlib.inflateSync(data, { maxOutputLength: 20 * 1024 * 1024 }); } catch { continue; } }
    else if (/\/Filter/.test(dict)) continue;
    const s = data.toString('latin1'); if (!/\b(Tj|TJ)\b/.test(s)) continue;
    text += `${contentText(s)}\n`;
  }
  text = text.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const letters = [...text].filter((c) => /[\p{L}\p{N}\s.,;:!?'"()₹%/-]/u.test(c)).length;
  if (text.length < 20 || letters / text.length < 0.85) throw new DocError('No readable text was found in this PDF (it may be scanned, or use fonts whose text cannot be read). Paste the text as a Text source instead.');
  return text;
}

export function htmlText(html: string): { title: string | null; text: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  const body = html.replace(/<(head|title|script|style|noscript|svg|nav|footer|header|form|iframe)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)\b[^>]*>/gi, '\n').replace(/<li\b[^>]*>/gi, '\n• ').replace(/<[^>]+>/g, ' ');
  return { title: title ? decodeEntities(title).trim().slice(0, 200) : null, text: decodeEntities(body).replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim() };
}

/** Splits text into passages of about `size` characters on paragraph (then sentence) boundaries, with a little overlap. */
export function chunk(text: string, size = 900): string[] {
  const paras = text.split(/\n{2,}|\n(?=[•\-*\d]+[.)]?\s)/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const pieces: string[] = [];
  for (const p of paras) { if (p.length <= size) { pieces.push(p); continue; } let cur = ''; for (const s of p.split(/(?<=[.!?।])\s+/)) { if ((cur + s).length > size && cur) { pieces.push(cur.trim()); cur = ''; } cur += `${s} `; while (cur.length > size) { pieces.push(cur.slice(0, size)); cur = cur.slice(size - 100); } } if (cur.trim()) pieces.push(cur.trim()); }
  const out: string[] = []; let cur = '';
  for (const p of pieces) { if (cur && (cur.length + p.length + 2) > size) { out.push(cur); const tail = cur.slice(-120); cur = `${tail.slice(tail.indexOf(' ') + 1)}\n${p}`; } else cur = cur ? `${cur}\n${p}` : p; }
  if (cur) out.push(cur);
  return out;
}
