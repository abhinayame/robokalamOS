import { Link, NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../auth';

/**
 * Phase 62: the WhatsApp Engage frame. A module bar across the top of every Engage page (Dashboard, Live chat, Contacts, Campaigns,
 * Automation, Commerce, Manage, Developers) with the open module's pages as a second row. Our own line icons and green look; the pages
 * are the same routes as the sidebar, and only people allowed to open a page see it.
 */
type Page = { to: string; label: string; perm: string; end?: boolean };
type Module = { id: string; label: string; icon: IconName; pages: Page[] };
const R = 'engage:read';
export const ENGAGE_MODULES: Module[] = [
  { id: 'dash', label: 'Dashboard', icon: 'dash', pages: [{ to: '/engage', label: 'Overview', perm: R, end: true }, { to: '/engage/usage', label: 'Usage & spend', perm: R }, { to: '/engage/reports', label: 'Reports', perm: R }, { to: '/bots/scorecard', label: 'Team scorecard', perm: 'crm:read' }] },
  { id: 'chat', label: 'Live chat', icon: 'chat', pages: [{ to: '/bots/inbox', label: 'Team inbox', perm: 'crm:read' }] },
  { id: 'contacts', label: 'Contacts', icon: 'people', pages: [{ to: '/engage/contacts', label: 'Contacts', perm: R }, { to: '/engage/tags', label: 'Tags', perm: R }, { to: '/engage/consent', label: 'Opt-ins', perm: R }] },
  { id: 'camp', label: 'Campaigns', icon: 'send', pages: [{ to: '/engage/campaigns', label: 'WhatsApp campaigns', perm: R }, { to: '/bots/broadcasts', label: 'Broadcasts', perm: 'comms:read' }, { to: '/engage/api-campaigns', label: 'API campaigns', perm: R }, { to: '/engage/email', label: 'E-mail campaigns', perm: R }, { to: '/bots/sequences', label: 'Drips', perm: 'crm:read' }, { to: '/engage/ab-tests', label: 'A/B tests', perm: R }, { to: '/engage/send-time', label: 'Best send time', perm: R }, { to: '/engage/sms', label: 'SMS fallback', perm: R }] },
  { id: 'auto', label: 'Automation', icon: 'flow', pages: [{ to: '/bots', label: 'Chatbots', perm: 'crm:read', end: true }, { to: '/engage/workflows', label: 'Workflows', perm: R }, { to: '/engage/agents', label: 'AI agents', perm: R }, { to: '/engage/auto-replies', label: 'Keywords & auto-replies', perm: R }, { to: '/engage/forms', label: 'Form answers', perm: R }, { to: '/engage/comments', label: 'Comment replies', perm: R }, { to: '/engage/callbacks', label: '"Call me" requests', perm: R }] },
  { id: 'shop', label: 'Commerce', icon: 'bag', pages: [{ to: '/engage/shop', label: 'Shop & orders', perm: R }, { to: '/engage/links', label: 'Links, QR & widget', perm: R }, { to: '/engage/catalogue', label: 'WhatsApp catalogue', perm: R }, { to: '/workshops', label: 'School workshops', perm: 'crm:read' }] },
  { id: 'manage', label: 'Manage', icon: 'sliders', pages: [{ to: '/engage/templates', label: 'Templates', perm: R }, { to: '/engage/numbers', label: 'Numbers & profile', perm: R }, { to: '/engage/teams', label: 'Teams', perm: R }] },
  { id: 'dev', label: 'Developers', icon: 'code', pages: [{ to: '/engage/developers', label: 'API keys & webhooks', perm: 'engage:manage|engage:developer' }] },
];
export const isEngagePath = (p: string) => /^\/(engage|bots|workshops)(\/|$)/.test(p);

const matches = (path: string, p: Page) => (p.end ? path === p.to : path === p.to || path.startsWith(`${p.to}/`));
export function engageWhere(path: string): { module?: Module; page?: Page } {
  let best: { module?: Module; page?: Page } = {};
  for (const m of ENGAGE_MODULES) for (const p of m.pages) if (matches(path, p) && (!best.page || p.to.length > best.page.to.length)) best = { module: m, page: p };
  // a bot being edited (/bots/<id>) belongs to Chatbots
  if (!best.module && /^\/bots\//.test(path)) best = { module: ENGAGE_MODULES.find((m) => m.id === 'auto') };
  return best;
}

type IconName = 'dash' | 'chat' | 'people' | 'send' | 'flow' | 'bag' | 'sliders' | 'code';
const PATHS: Record<IconName, string> = {
  dash: 'M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z',
  chat: 'M5 5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6l-4 3.5V17H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zM8 10h8M8 13h5',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.6-3.4 3.2-5.5 6.5-5.5s5.9 2.1 6.5 5.5M16 4.3a3.5 3.5 0 0 1 0 6.4M18.5 14.8c1.7.8 2.8 2.6 3 5.2',
  send: 'M21 3 10 14M21 3l-6.5 18-4.5-7-7-4.5z',
  flow: 'M6 3v6M6 15v6M3 6h6M15 6h6M18 9v6M18 15a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM6 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM9 12h6',
  bag: 'M5 8h14l-1.2 11.2A2 2 0 0 1 15.8 21H8.2a2 2 0 0 1-2-1.8zM9 8V6a3 3 0 0 1 6 0v2',
  sliders: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0M16 4v4M10 10v4M18 16v4',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 4l-3 16',
};
export function EgIcon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round"><path d={PATHS[name]} /></svg>;
}

export function EngageModuleBar() {
  const { canAny } = useAuth(); const { pathname } = useLocation();
  const path = pathname.replace(/\/$/, '') || '/';
  const ok = (p: Page) => canAny(...p.perm.split('|'));
  const mods = ENGAGE_MODULES.map((m) => ({ ...m, pages: m.pages.filter(ok) })).filter((m) => m.pages.length);
  if (!mods.length) return null;
  const here = engageWhere(path).module; const open = mods.find((m) => m.id === here?.id);
  return <nav className="hr-modbar eg-modbar" aria-label="WhatsApp Engage modules">
    <div className="hr-mods" role="tablist">
      <span className="eg-logo" aria-hidden><EgIcon name="chat" size={16} /></span>
      {mods.map((m) => <Link key={m.id} to={m.pages[0]!.to} role="tab" aria-selected={open?.id === m.id} className={`hr-mod${open?.id === m.id ? ' on' : ''}`}>
        <EgIcon name={m.icon} />{m.label}</Link>)}
    </div>
    {open && open.pages.length > 1 && <div className="hr-subs">{open.pages.map((p) =>
      <NavLink key={p.to} to={p.to} end={p.end} className={({ isActive }) => `hr-sub${isActive ? ' on' : ''}`}>{p.label}</NavLink>)}</div>}
  </nav>;
}
