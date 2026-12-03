import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, friendly } from '../api';
import { useAuth } from '../auth';
import { Async, useFetch, useToast } from '../components/ui';
import { KIKO } from './demoStyle';

export const TRIGGER_LABEL: Record<string, string> = { keyword: 'When a message matches keywords', first_message: "When someone messages for the first time", ad: 'When someone comes from a WhatsApp ad', fallback: 'When no other bot understands' };
export const triggerSummary = (f: any) => f.trigger_type === 'keyword' ? `Keywords: ${f.keywords.slice(0, 6).join(', ')}${f.keywords.length > 6 ? '…' : ''}${f.match_mode === 'contains' ? ' (anywhere in the message)' : ''}` : TRIGGER_LABEL[f.trigger_type];

/** The bot builder home: your bots, and ready-made templates to start from. */
export default function Bots() {
  const { can } = useAuth(); const build = can('comms:manage'); const nav = useNavigate(); const toast = useToast();
  const q = useFetch(() => api.get('/api/bots/flows').then((r) => r.data), []);
  const t = useFetch(() => api.get('/api/bots/templates').then((r) => r.data as any[]), []);
  const [busy, setBusy] = useState(''); const [err, setErr] = useState('');
  const go = async (key: string, fn: () => Promise<void>) => { setBusy(key); setErr(''); try { await fn(); } catch (e) { setErr(friendly(e)); } finally { setBusy(''); } };
  const create = (template_key?: string) => go(template_key ?? 'blank', async () => { const r = (await api.post('/api/bots/flows', template_key ? { template_key } : {})).data; nav(`/bots/${r.id}`); });
  return (
    <div className="rkf-admin">
      <section className="rk-hq" style={{ paddingBottom: 22 }}>
        <span className="tag">🤖 WhatsApp bots</span>
        <h1><img src={KIKO} alt="" /> Bot builder</h1>
        <p className="lead">Build automatic WhatsApp replies without code: menus with buttons, questions that save answers, and steps that book a workshop, save an enquiry or hand over to your team. Try every bot in the simulator before switching it on.</p>
        <div className="rk-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {build && <button className="rk-btn sun sm" disabled={!!busy} onClick={() => void create()}>+ Blank bot</button>}
          <Link className="rk-btn glass sm" to="/bots/inbox">💬 WhatsApp inbox</Link>
        </div>
      </section>
      {err && <div className="rk-alert bad" style={{ marginBottom: 12 }}>{err}</div>}
      <Async q={q}>{(d: any) => <>
        {!d.replies_possible && <div className="rk-alert warn" style={{ marginBottom: 12 }}>Bots reply through the WhatsApp Cloud API (Meta). Set WHATSAPP_PROVIDER=meta with the Meta keys on the server to make them live. You can still build and test them here.</div>}
        <h2 className="rk-display" style={{ margin: '6px 0 10px' }}>Your bots ({d.flows.length})</h2>
        {!d.flows.length ? <div className="rk-card"><div className="rk-empty"><img src={KIKO} alt="" />No bots yet. Start from a template below.</div></div> : (
          <div className="rk-botgrid">{d.flows.map((f: any) => (
            <div key={f.id} className={`rk-botcard ${f.active ? 'on' : ''}`}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                <b className="rk-display" style={{ fontSize: 17 }}>{f.name}</b>
                <span className={`rk-chip ${f.active ? 'ok' : 'grey'}`}>{f.active ? '● Live' : 'Off'}</span>
              </div>
              <div style={{ fontSize: 13, color: 'var(--rk-muted)' }}>{triggerSummary(f)}</div>
              <div style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>{f.definition.steps.length} step{f.definition.steps.length === 1 ? '' : 's'} · started {f.runs} time{f.runs === 1 ? '' : 's'}</div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto' }}>
                <Link className="rk-btn primary xs" to={`/bots/${f.id}`}>{build ? 'Edit' : 'Open'}</Link>
                {build && <button className="rk-btn ghost xs" disabled={!!busy} onClick={() => void go(f.id, async () => { await api.post(`/api/bots/flows/${f.id}/active`, { active: !f.active }); toast(f.active ? 'Switched off.' : 'Live! It answers on WhatsApp now.'); q.reload(); })}>{f.active ? 'Switch off' : 'Switch on'}</button>}
                {build && <button className="rk-btn ghost xs" disabled={!!busy} onClick={() => void go(f.id, async () => { const r = (await api.post(`/api/bots/flows/${f.id}/duplicate`)).data; nav(`/bots/${r.id}`); })}>Duplicate</button>}
                {build && <button className="rk-btn ghost xs" disabled={!!busy} onClick={() => { if (confirm(`Delete "${f.name}"?`)) void go(f.id, async () => { await api.del(`/api/bots/flows/${f.id}`); q.reload(); }); }}>Delete</button>}
              </div>
            </div>))}</div>)}
      </>}</Async>
      {build && <>
        <h2 className="rk-display" style={{ margin: '24px 0 4px' }}>Start from a template</h2>
        <p style={{ margin: '0 0 12px', color: 'var(--rk-muted)', fontSize: 13.5 }}>Each template is copied into your bots, switched off. Fill in anything marked [Edit: …], test it, then switch it on.</p>
        <Async q={t}>{(list: any[]) => <div className="rk-botgrid">{list.map((x) => (
          <div key={x.key} className="rk-botcard tpl">
            <div style={{ fontSize: 30 }}>{x.icon}</div>
            <b className="rk-display" style={{ fontSize: 17 }}>{x.name}</b>
            <div style={{ fontSize: 13, color: 'var(--rk-ink-soft)' }}>{x.description}</div>
            <div style={{ fontSize: 12.5, color: 'var(--rk-muted)' }}>{triggerSummary({ ...x, match_mode: 'exact' })} · {x.steps} step{x.steps === 1 ? '' : 's'}</div>
            <button className="rk-btn ghost xs" style={{ marginTop: 'auto', alignSelf: 'flex-start' }} disabled={!!busy} onClick={() => void create(x.key)}>{busy === x.key ? 'Adding…' : 'Use this template'}</button>
          </div>))}</div>}</Async>
      </>}
    </div>
  );
}
