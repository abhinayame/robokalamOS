import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Lang } from './familyLang.js';

/**
 * Phase 48: Telugu and Hindi in PDFs (report cards, receipts, admission forms).
 * After `withLang(doc, lang)`, every `doc.text()` that contains Telugu or Devanagari letters is drawn in an Indian font
 * (Hind Guntur for Telugu, Hind for Hindi; both also have English letters, digits and ₹, so a mixed line stays on one
 * baseline). Lines without Indian letters keep the font the page already uses, and English documents are not touched.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../assets/fonts');
const FILES = {
  te: [path.join(dir, 'HindGuntur-Regular.ttf'), path.join(dir, 'HindGuntur-Bold.ttf')],
  hi: [path.join(dir, 'Hind-Regular.ttf'), path.join(dir, 'Hind-Bold.ttf')],
} as const;

const INDIC = /[ऀ-ॿఀ-౿꣠-ꣿ]/;
export const hasIndic = (s: unknown) => typeof s === 'string' && INDIC.test(s);

export function withLang(doc: PDFKit.PDFDocument, lang: Lang) {
  if (lang === 'en') return doc;
  const d = doc as any;
  d.registerFont('IND', FILES[lang][0]); d.registerFont('IND-B', FILES[lang][1]);
  let current = 'Helvetica';
  const font0 = d.font.bind(d); const text0 = d.text.bind(d);
  d.font = (src: any, ...rest: any[]) => { if (typeof src === 'string' && src !== 'IND' && src !== 'IND-B') current = src; return font0(src, ...rest); };
  d.text = (t: any, ...args: any[]) => {
    if (!hasIndic(t)) return text0(t, ...args);
    const latin = current;
    font0(/bold|^B$/i.test(latin) ? 'IND-B' : 'IND');
    const last = args.length - 1; const o = args[last];
    if (o && typeof o === 'object' && 'characterSpacing' in o) args[last] = { ...o, characterSpacing: 0 };   // spacing would break the joined letters
    text0(t, ...args);
    font0(latin);
    return d;
  };
  return doc;
}
