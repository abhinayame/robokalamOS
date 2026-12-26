import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, friendly } from '../api';
import { useFetch, useToast } from '../components/ui';

/** Phase 54: alerts for the organization's own admins: WhatsApp number problems, failing messages, low kits, overdue school invoices. */
const LINK: Record<string, string> = { whatsapp_connection: '/engage/numbers', whatsapp_failing: '/engage/reports', kits_low: '/ops', scheduled_failed: '/bots/inbox', school_invoices_overdue: '/ops' };
export default function Alerts() {
  const toast = useToast();
  const a = useFetch(() => api.get('/api/alerts').then((r) => r.data as any), []);
  const [f, setF] = useState<{ enabled: boolean; user_ids: string[]; whatsapp_template_id: string; whatsapp_phones: string } | null>(null);
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  useEffect(() => { if (a.data) setF({ ...a.data.settings, whatsapp_template_id: a.data.settings.whatsapp_template_id ?? '' }); }, [a.data]);
  const label = (rule: string) => a.data?.rules.find((r: any) => r.rule === rule)?.label ?? rule;
  const save = async () => { setErr(''); try { await api.put('/api/alerts', { ...f, whatsapp_template_id: f!.whatsapp_template_id || null, whatsapp_phones: f!.whatsapp_phones.trim() || null }); toast('Saved.'); a.reload(); } catch (e) { setErr(friendly(e)); } };
  const check = async () => { setBusy(true); try { await api.post('/api/alerts/check'); a.reload(); toast('Checked now.'); } catch (e) { toast(friendly(e)); } finally { setBusy(false); } };
  return <div className="rkf-admin">
    <div className="rk-toolbar" style={{ marginBottom: 12 }}><h1 className="rk-display" style={{ margin: 0, fontSize: 28 }}>🔔 Alerts</h1><button className="rk-btn ghost sm" disabled={busy} onClick={() => void check()}>{busy ? 'Checking…' : 'Check now'}</button></div>
    <p className="rk-hint" style={{ marginTop: 0 }}>Checked every 5 minutes. When something starts or stops going wrong, the people below get a notification and an e-mail, and a WhatsApp message if you choose an approved template.</p>
    <div className="rk-card" style={{ padding: 12, marginBottom: 12 }}>
      <b>Now</b>
      <div style={{ display: 'grid', gap: 6, marginTop: 8 }}>{(a.data?.firing ?? []).map((x: any) => <div key={x.id} className="rk-alert bad"><b>{label(x.rule)}</b>: {x.detail} <Link to={LINK[x.rule] ?? '/'}>Open</Link></div>)}
        {a.data && !a.data.firing.length && <div className="rk-alert ok">✓ Nothing is wrong right now.</div>}</div>
      {!!a.data?.recent.length && <details style={{ marginTop: 8 }}><summary className="rk-hint">Recently fixed ({a.data.recent.length})</summary>
        <table className="rk-table"><tbody>{a.data.recent.map((x: any) => <tr key={x.id}><td>{label(x.rule)}</td><td className="rk-hint">{x.detail}</td><td className="rk-hint">{new Date(x.resolved_at).toLocaleString('en-IN')}</td></tr>)}</tbody></table></details>}
    </div>
    {f && <div className="rk-card" style={{ padding: 12, display: 'grid', gap: 8 }}>
      <label style={{ display: 'flex', gap: 6 }}><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} /> Send alerts</label>
      <div className="rk-mini">Who gets them <span className="rk-hint">(nobody ticked: everyone who is an organization admin)</span></div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{(a.data?.people ?? []).map((p: any) => <label key={p.id} style={{ display: 'flex', gap: 4, fontSize: 13.5 }}><input type="checkbox" checked={f.user_ids.includes(p.id)} onChange={(e) => setF({ ...f, user_ids: e.target.checked ? [...f.user_ids, p.id] : f.user_ids.filter((x) => x !== p.id) })} />{p.full_name}</label>)}</div>
      <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>Also on WhatsApp, with this approved template (one value: the alert text)
        <select className="rk-input rk-sm" value={f.whatsapp_template_id} onChange={(e) => setF({ ...f, whatsapp_template_id: e.target.value })}><option value="">No WhatsApp alerts</option>{(a.data?.templates ?? []).map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      {!a.data?.templates?.length && <span className="rk-hint">No approved template with exactly one value yet. Make a Utility template such as "Robokalam OS alert: {'{{1}}'}" in <Link to="/engage/templates">Templates</Link>.</span>}
      {f.whatsapp_template_id && <label className="rk-mini" style={{ display: 'grid', gap: 4 }}>WhatsApp numbers (comma separated)<input className="rk-input rk-sm" maxLength={200} value={f.whatsapp_phones} onChange={(e) => setF({ ...f, whatsapp_phones: e.target.value })} /></label>}
      {err && <div className="rk-alert bad">{err}</div>}
      <button className="rk-btn primary sm" style={{ justifySelf: 'start' }} onClick={() => void save()}>Save</button>
    </div>}
  </div>;
}
