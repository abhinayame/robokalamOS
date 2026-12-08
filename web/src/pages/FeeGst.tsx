import { useEffect, useState } from 'react';
import { api, qs } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Field, useAction, useFetch, useToast } from '../components/ui';

/**
 * Phase 45: GST tax invoices. Off until the school enters its GSTIN; then every payment gets a numbered tax invoice (fee treated as
 * tax-inclusive, split into CGST and SGST). The accountant downloads the GST register, and Tally or Zoho sales vouchers with the tax lines.
 */
const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const fyStart = () => { const d = new Date(); const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1; return `${y}-04-01`; };
const today = () => new Intl.DateTimeFormat('en-CA').format(new Date());

export function GstTab() {
  const { can } = useAuth(); const manage = can('fee:manage');
  const q = useFetch(() => api.get('/api/fees/gst-settings').then((r) => r.data), []);
  const [f, setF] = useState<any>(null); const [range, setRange] = useState({ from: fyStart(), to: today() });
  useEffect(() => { if (q.data) setF({ ...q.data, gstin: q.data.gstin ?? '', gst_state: q.data.gst_state ?? '', gst_legal_name: q.data.gst_legal_name ?? '', invoice_prefix: q.data.invoice_prefix ?? '' }); }, [q.data]);
  const { busy, run } = useAction(); const toast = useToast();
  const gstinOk = !f?.gstin || GSTIN.test(String(f.gstin).toUpperCase());
  const save = () => run(async () => { await api.put('/api/fees/gst-settings', { gst_enabled: f.gst_enabled, gstin: f.gstin || null, gst_rate: Number(f.gst_rate), gst_sac: f.gst_sac, gst_state: f.gst_state || null, gst_legal_name: f.gst_legal_name || null, invoice_prefix: f.invoice_prefix || null, tally_sales_ledger: f.tally_sales_ledger }); q.reload(); }, 'GST settings saved.');
  const issue = () => run(async () => { const r = await api.post('/api/fees/invoices/issue-missing', range); toast(r.data.issued ? `Issued ${r.data.issued} invoice${r.data.issued === 1 ? '' : 's'}.` : 'Every payment in these dates already has an invoice.'); });
  const dl = (url: string, name: string) => run(() => api.getFile(url, name));
  return <Async q={q}>{() => !f ? null : <div className="stack">
    <div className="card">
      <div className="card-head"><h2>GST invoices</h2>{q.data.gst_enabled ? <Badge tone="ok">On</Badge> : <Badge>Off</Badge>}</div>
      <div className="card-pad stack" style={{ gap: 12 }}>
        <p className="muted small" style={{ margin: 0 }}>When on, every payment gets a tax invoice numbered per financial year (April–March). Fees are treated as including GST: an ₹1,180 payment at 18% is ₹1,000 taxable value plus ₹90 CGST and ₹90 SGST. Check the rate and SAC with your accountant; education services can be exempt.</p>
        <label className="row" style={{ gap: 8 }}><input type="checkbox" disabled={!manage} checked={!!f.gst_enabled} onChange={(e) => setF({ ...f, gst_enabled: e.target.checked })} /> <b>Issue a GST tax invoice with every payment</b></label>
        <div className="grid cols-3 gst-form">
          <Field label="GSTIN" hint={gstinOk ? '15 characters, e.g. 36ABCDE1234F1Z5' : 'That does not look like a GSTIN.'}><input className={`input mono ${gstinOk ? '' : 'invalid'}`} disabled={!manage} maxLength={15} value={f.gstin} onChange={(e) => setF({ ...f, gstin: e.target.value.toUpperCase().replace(/\s/g, '') })} /></Field>
          <Field label="Legal name on invoices"><input className="input" disabled={!manage} value={f.gst_legal_name} onChange={(e) => setF({ ...f, gst_legal_name: e.target.value })} placeholder="As on the GST certificate" /></Field>
          <Field label="State (place of supply)"><input className="input" disabled={!manage} value={f.gst_state} onChange={(e) => setF({ ...f, gst_state: e.target.value })} placeholder="Telangana" /></Field>
          <Field label="GST rate (%)"><input className="input" disabled={!manage} inputMode="decimal" value={f.gst_rate} onChange={(e) => setF({ ...f, gst_rate: e.target.value.replace(/[^\d.]/g, '') })} /></Field>
          <Field label="SAC code"><input className="input mono" disabled={!manage} value={f.gst_sac} onChange={(e) => setF({ ...f, gst_sac: e.target.value.replace(/\D/g, '') })} /></Field>
          <Field label="Invoice number prefix" hint="Up to 6 letters, e.g. RK → RK/2627/0001"><input className="input mono" disabled={!manage} maxLength={6} value={f.invoice_prefix} onChange={(e) => setF({ ...f, invoice_prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '') })} /></Field>
          <Field label="Sales ledger in Tally"><input className="input" disabled={!manage} value={f.tally_sales_ledger} onChange={(e) => setF({ ...f, tally_sales_ledger: e.target.value })} /></Field>
        </div>
        {manage && <div><button className="btn primary" disabled={busy || !gstinOk || (f.gst_enabled && (!f.gstin || !f.gst_state))} onClick={() => void save()}>Save GST settings</button></div>}
      </div>
    </div>
    <div className="card">
      <div className="card-head"><h2>Registers and exports</h2></div>
      <div className="card-pad stack" style={{ gap: 12 }}>
        <div className="row wrap" style={{ gap: 8 }}>
          <Field label="From"><input className="input" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
          <Field label="To"><input className="input" type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
        </div>
        <div className="row wrap" style={{ gap: 8 }}>
          <button className="btn" disabled={busy || range.to < range.from} onClick={() => dl(`/api/fees/gst-register.csv${qs(range)}`, `gst-register-${range.from}-to-${range.to}.csv`)}>⬇ GST register (CSV)</button>
          {can('ops:read') && <>
            <button className="btn" disabled={busy || range.to < range.from} onClick={() => dl(`/api/ops/export${qs({ kind: 'gst_sales', format: 'tally', ...range })}`, `gst-sales-${range.from}-to-${range.to}.xml`)}>⬇ Tally sales vouchers (XML)</button>
            <button className="btn" disabled={busy || range.to < range.from} onClick={() => dl(`/api/ops/export${qs({ kind: 'gst_sales', format: 'zoho', ...range })}`, `gst-sales-${range.from}-to-${range.to}.csv`)}>⬇ Zoho Books invoices (CSV)</button></>}
          {manage && q.data.gst_enabled && <button className="btn" disabled={busy || range.to < range.from} onClick={() => void issue()}>Issue invoices for earlier payments</button>}
        </div>
        <p className="muted small" style={{ margin: 0 }}>Tally needs ledgers named “{f.tally_sales_ledger || 'Course Fees'}”, “Output CGST” and “Output SGST”, and one for each family (the buyer name on the invoice). Import through Gateway of Tally → Import → Vouchers. Monthly tax per branch is on Operations → Branches.</p>
      </div>
    </div>
  </div>}</Async>;
}
