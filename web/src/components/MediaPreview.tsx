import { useState } from 'react';

/**
 * A photo, video or document from a public https link, shown the way WhatsApp shows it: bot media steps, template headers and
 * messages the team sent. If the link cannot be shown (not public, not a direct link, removed) it says so and keeps the link.
 */
export type LinkKind = 'image' | 'video' | 'document' | 'audio' | string;
export const isHttps = (u: unknown): u is string => typeof u === 'string' && /^https:\/\/\S+$/i.test(u.trim());

export function LinkMedia({ url, kind, name, max = 240 }: { url: string; kind: LinkKind; name?: string | null; max?: number }) {
  const [broken, setBroken] = useState(false);
  if (!isHttps(url)) return null;
  const open = <a href={url} target="_blank" rel="noopener noreferrer" className="rk-hint" style={{ wordBreak: 'break-all' }}>{name || url.replace(/^https:\/\//, '').slice(0, 60)} ↗</a>;
  if (broken) return <div className="rk-hint">⚠️ This {kind === 'video' ? 'video' : kind === 'audio' ? 'audio' : 'photo'} cannot be shown here (the link may not be public or not a direct link to the file). {open}</div>;
  if (kind === 'image') return <a href={url} target="_blank" rel="noopener noreferrer" title="Open full size" style={{ display: 'inline-block' }}>
    <img src={url} alt={name || 'Photo'} loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} style={{ maxWidth: max, maxHeight: max * 1.25, borderRadius: 8, display: 'block' }} /></a>;
  if (kind === 'video') return <video controls preload="metadata" src={url} onError={() => setBroken(true)} style={{ maxWidth: max, borderRadius: 8, display: 'block' }} />;
  if (kind === 'audio') return <audio controls preload="metadata" src={url} onError={() => setBroken(true)} />;
  return <a href={url} target="_blank" rel="noopener noreferrer" className="rk-btn ghost xs">📄 {name || 'Document'} ↗</a>;
}

/** Under a link field in a form: what the family will receive, once the link is a full https link. */
export function UrlPreview({ url, kind, name }: { url: string | null | undefined; kind: LinkKind; name?: string | null }) {
  if (!url?.trim()) return null;
  if (!isHttps(url.trim())) return <div className="rk-hint">Use a full link that starts with https://</div>;
  return <div style={{ display: 'grid', gap: 4 }}><span className="rk-mini">Preview</span><LinkMedia url={url.trim()} kind={kind} name={name} max={180} /></div>;
}
