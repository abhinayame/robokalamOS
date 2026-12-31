import { createContext, useContext } from 'react';
import { NavLink } from 'react-router-dom';

/**
 * Where the open page sits in the menu: its menu part ("Finance"), the page ("Fees"), that part's colour and its other pages.
 * Layout works it out from the same menu the sidebar shows (so only pages the person may open), and the page header and the
 * section bar read it. Pages outside the menu simply get no breadcrumb or bar.
 */
export type SectionPage = { to: string; label: string; end?: boolean };
export type Section = { group: string; page?: string; hue: string; pages: SectionPage[]; activeTo?: string };
export const SectionCtx = createContext<Section | null>(null);
export const useSection = () => useContext(SectionCtx);

/** The other pages of the open menu part as tabs under the top bar. */
export function SectionBar({ s }: { s: Section }) {
  if (s.pages.length < 2) return null;
  return <nav className="hr-modbar sec-bar" aria-label={`${s.group} pages`}>
    <div className="hr-subs"><span className="sec-name">{s.group}</span>
      {s.pages.map((p) => <NavLink key={p.to} to={p.to} end className={() => `hr-sub${p.to === s.activeTo ? ' on' : ''}`}>{p.label}</NavLink>)}</div>
  </nav>;
}
