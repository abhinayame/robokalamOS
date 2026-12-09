/**
 * Photos and videos before they are uploaded (runs in the browser, no extra service).
 *
 * Photos: phone pictures are often 3–12 MB and 4000+ pixels wide, larger than the upload limit and slow for parents on mobile data.
 * A JPEG, PNG or WebP over 1 MB (or wider/taller than 2048 px) is redrawn at most 2048 px on its longest side: JPEG stays JPEG,
 * PNG and WebP become WebP (keeps transparency). The phone's rotation is applied first. Redrawing also drops the hidden photo data
 * (EXIF), including the GPS location, which matters for photos of children. GIFs (may be animated) and PDFs are left alone, and if
 * anything goes wrong, or the result is not smaller, the original file is used.
 *
 * Videos: iPhones record in HEVC ("High Efficiency") by default. Those play on Apple devices but not in Firefox, nor in Chrome on
 * many Android phones and Windows PCs. `isHevc` spots them so the uploader can be warned before uploading.
 */
export const SHRINK_OVER_BYTES = 1024 * 1024;
export const MAX_SIDE = 2048;

export function shrunkSize(w: number, h: number, max = MAX_SIDE): { w: number; h: number } {
  const s = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

export async function shrinkImage(file: File): Promise<File> {
  const type = file.type.toLowerCase();
  if (!/^image\/(jpeg|png|webp)$/.test(type) || typeof createImageBitmap !== 'function') return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const big = bmp.width > MAX_SIDE || bmp.height > MAX_SIDE;
    if (!big && file.size <= SHRINK_OVER_BYTES) { bmp.close(); return file; }
    const { w, h } = shrunkSize(bmp.width, bmp.height);
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d'); if (!ctx) { bmp.close(); return file; }
    ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bmp, 0, 0, w, h); bmp.close();
    const outType = type === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, outType, outType === 'image/jpeg' ? 0.85 : 0.9));
    if (!blob || blob.type !== outType || blob.size >= file.size) return file;          // no WebP support, or nothing gained
    const base = file.name.replace(/\.[^.]+$/, '') || 'photo';
    return new File([blob], `${base}.${outType === 'image/jpeg' ? 'jpg' : 'webp'}`, { type: outType, lastModified: file.lastModified });
  } catch { return file; }
}

/** True when the bytes contain an HEVC video track ('hvc1' or 'hev1' sample entry). */
export function hasHevcBox(b: Uint8Array): boolean {
  for (let i = 0; i + 4 <= b.length; i++) {
    if (b[i] === 0x68 && (b[i + 1] === 0x76 && b[i + 2] === 0x63 && b[i + 3] === 0x31 || b[i + 1] === 0x65 && b[i + 2] === 0x76 && b[i + 3] === 0x31)) return true;
  }
  return false;
}

/** Looks in the first and last 4 MB of an MP4/MOV, where the video's description (the 'moov' box) is kept. */
export async function isHevc(file: Blob): Promise<boolean> {
  try {
    const part = 4 * 1024 * 1024;
    const head = new Uint8Array(await file.slice(0, part).arrayBuffer());
    if (hasHevcBox(head)) return true;
    if (file.size <= part) return false;
    return hasHevcBox(new Uint8Array(await file.slice(Math.max(part, file.size - part)).arrayBuffer()));
  } catch { return false; }
}

export const HEVC_WARNING = 'This video is in the iPhone "High Efficiency" (HEVC) format. It plays on iPhones and Macs, but many parents on Android, Windows or Firefox will not be able to watch it.\n\nTo fix it for next time: iPhone Settings → Camera → Formats → "Most Compatible", then record again.\n\nUpload this video anyway?';
