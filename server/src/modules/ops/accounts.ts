import { Router } from 'express';
import { z } from 'zod';
import { exec, query, queryOne } from '../../db/pool.js';
import { audit } from '../../lib/audit.js';
import { badRequest } from '../../lib/errors.js';
import { ok, parse, wrap } from '../../lib/http.js';
import { orgIdOf, requireOrg, requirePerm } from '../../middleware/auth.js';
import { zonedToUtc } from '../attendance/time.js';
import { orgInfo } from '../fees/service.js';
import { fromPaise, toPaise } from '../fees/money.js';
import { prevMonth } from '../progress/report.js';

/**
 * Phase 36: the multi-branch dashboard (one row per branch, this month against last month) and the exports to Tally (XML vouchers)
 * and Zoho Books (CSV): fee receipts, school programme invoices and paid payroll.
 */
export const accounts = Router(); // mounted at /api/ops
accounts.use(requireOrg);
const read = requirePerm('ops:read');
const monthRe = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM.');
const nextMonth = (m: string) => { const [y, mm] = m.split('-').map(Number); return mm === 12 ? `${y! + 1}-01` : `${y}-${String(mm! + 1).padStart(2, '0')}`; };
const r1 = (n: number) => Math.round(n * 10) / 10;
/** The branch a child belongs to: their own branch, else the branch of their first active batch. */
const LBRANCH = `COALESCE(l.branch_id, (SELECT b2.branch_id FROM learner_batch_memberships m2 JOIN batches b2 ON b2.id = m2.batch_id WHERE m2.learner_id = l.id AND m2.status = 'active' ORDER BY m2.joined_at LIMIT 1), '')`;

async function branchNumbers(orgId: string, month: string, tz: string) {
  const from = zonedToUtc(`${month}-01`, '00:00', tz); const to = zonedToUtc(`${nextMonth(month)}-01`, '00:00', tz);
  const end = month === new Date().toISOString().slice(0, 7) ? new Date() : to;
  const q = async (sql: string, args: unknown[]) => new Map((await query(sql, args)).map((r) => [String(r.branch ?? ''), r]));
  const students = await q(`SELECT COALESCE(b.branch_id, '') AS branch, COUNT(DISTINCT m.learner_id) AS active,
      COUNT(DISTINCT IF(m.joined_at >= $2 AND m.joined_at < $3, m.learner_id, NULL)) AS joined
    FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id AND b.deleted_at IS NULL JOIN learners l ON l.id = m.learner_id AND l.deleted_at IS NULL
    WHERE m.org_id = $1 AND (m.status = 'active' AND m.joined_at < $4 OR m.joined_at < $4 AND m.left_at >= $4) GROUP BY COALESCE(b.branch_id, '')`, [orgId, from, to, end]);
  const left = await q(`SELECT COALESCE(b.branch_id, '') AS branch, COUNT(DISTINCT m.learner_id) AS n FROM learner_batch_memberships m JOIN batches b ON b.id = m.batch_id
    WHERE m.org_id = $1 AND m.status IN ('left','completed') AND m.left_at >= $2 AND m.left_at < $3 GROUP BY COALESCE(b.branch_id, '')`, [orgId, from, to]);
  const cap = await q(`SELECT COALESCE(b.branch_id, '') AS branch, SUM(b.capacity) AS capacity, COUNT(*) AS batches,
      SUM((SELECT COUNT(*) FROM learner_batch_memberships x WHERE x.batch_id = b.id AND x.status = 'active')) AS seated
    FROM batches b WHERE b.org_id = $1 AND b.deleted_at IS NULL AND b.status = 'active' GROUP BY COALESCE(b.branch_id, '')`, [orgId]);
  const classes = await q(`SELECT COALESCE(b.branch_id, '') AS branch, COUNT(DISTINCT IF(s.status = 'completed', s.id, NULL)) AS held, COUNT(DISTINCT IF(s.status = 'cancelled', s.id, NULL)) AS cancelled,
      SUM(a.status IN ('present','late')) AS att_ok, SUM(a.status IN ('present','late','absent')) AS att_n
    FROM class_sessions s JOIN batches b ON b.id = s.batch_id LEFT JOIN attendance a ON a.session_id = s.id
    WHERE s.org_id = $1 AND s.starts_at >= $2 AND s.starts_at < $3 GROUP BY COALESCE(b.branch_id, '')`, [orgId, from, to]);
  const fees = await q(`SELECT ${LBRANCH} AS branch, COALESCE(SUM(p.amount - p.refunded_amount), 0) AS collected FROM payments p JOIN learners l ON l.id = p.learner_id
    WHERE p.org_id = $1 AND p.status <> 'voided' AND p.paid_at >= $2 AND p.paid_at < $3 GROUP BY ${LBRANCH}`, [orgId, from, to]);
  const due = await q(`SELECT ${LBRANCH} AS branch, COALESCE(SUM(i.amount - i.paid_amount), 0) AS overdue, COUNT(DISTINCT i.learner_id) AS families
    FROM fee_installments i JOIN learner_fees f ON f.id = i.learner_fee_id AND f.status = 'active' JOIN learners l ON l.id = i.learner_id AND l.deleted_at IS NULL
    WHERE i.org_id = $1 AND i.status IN ('pending','partial') AND i.due_date < CURDATE() GROUP BY ${LBRANCH}`, [orgId]);
  const trainers = await q(`SELECT COALESCE(b.branch_id, '') AS branch, COUNT(DISTINCT t.teacher_user_id) AS n FROM teacher_batch_memberships t JOIN batches b ON b.id = t.batch_id AND b.deleted_at IS NULL AND b.status = 'active'
    WHERE t.org_id = $1 AND t.removed_at IS NULL GROUP BY COALESCE(b.branch_id, '')`, [orgId]);
  const tax = await q(`SELECT ${LBRANCH} AS branch, COUNT(*) AS invoices, SUM(t.taxable) AS taxable, SUM(t.cgst + t.sgst + t.igst) AS gst FROM tax_invoices t JOIN payments p ON p.id = t.payment_id AND p.status <> 'voided'
    JOIN learners l ON l.id = t.learner_id WHERE t.org_id = $1 AND t.issued_at >= $2 AND t.issued_at < $3 GROUP BY ${LBRANCH}`, [orgId, from, to]);
  const refunds = await q(`SELECT ${LBRANCH} AS branch, COALESCE(SUM(p.refunded_amount), 0) AS refunded FROM payments p JOIN learners l ON l.id = p.learner_id
    WHERE p.org_id = $1 AND p.status <> 'voided' AND p.paid_at >= $2 AND p.paid_at < $3 AND p.refunded_amount > 0 GROUP BY ${LBRANCH}`, [orgId, from, to]);
  const low = await q(`SELECT s.branch_id AS branch, COUNT(*) AS n FROM inventory_stock s JOIN inventory_items i ON i.id = s.item_id AND i.org_id = $1 AND i.active = TRUE WHERE s.qty = 0 GROUP BY s.branch_id`, [orgId]);
  return { students, left, cap, classes, fees, due, trainers, low, tax, refunds };
}

accounts.get('/branches', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req); const org = await orgInfo(orgId);
  const month = req.query.month === undefined ? new Date().toISOString().slice(0, 7) : parse(monthRe, req.query.month);
  const branches = await query(`SELECT id, name, code, city FROM branches WHERE org_id = $1 AND deleted_at IS NULL AND status = 'active' ORDER BY name`, [orgId]);
  const [cur, prev] = await Promise.all([branchNumbers(orgId, month, org.tz), branchNumbers(orgId, prevMonth(month), org.tz)]);
  const rowFor = (id: string, n: typeof cur) => {
    const c = n.classes.get(id); const cp = n.cap.get(id); const okA = Number(c?.att_ok ?? 0); const nA = Number(c?.att_n ?? 0);
    return { active: Number(n.students.get(id)?.active ?? 0), joined: Number(n.students.get(id)?.joined ?? 0), left: Number(n.left.get(id)?.n ?? 0),
      batches: Number(cp?.batches ?? 0), utilisation: Number(cp?.capacity) ? r1((Number(cp!.seated) / Number(cp!.capacity)) * 100) : null,
      classes_held: Number(c?.held ?? 0), classes_cancelled: Number(c?.cancelled ?? 0), attendance_pct: nA ? r1((okA / nA) * 100) : null,
      collected: Number(fromPaise(toPaise(n.fees.get(id)?.collected ?? 0))), overdue: Number(fromPaise(toPaise(n.due.get(id)?.overdue ?? 0))), overdue_families: Number(n.due.get(id)?.families ?? 0),
      refunded: Number(fromPaise(toPaise(n.refunds.get(id)?.refunded ?? 0))), invoices: Number(n.tax.get(id)?.invoices ?? 0),
      taxable: Number(fromPaise(toPaise(n.tax.get(id)?.taxable ?? 0))), gst: Number(fromPaise(toPaise(n.tax.get(id)?.gst ?? 0))),
      trainers: Number(n.trainers.get(id)?.n ?? 0), low_stock: Number(n.low.get(id)?.n ?? 0) };
  };
  const ids = [...branches.map((b) => b.id as string)];
  const unassigned = ['students', 'fees', 'classes', 'due'].some((k) => (cur as any)[k].has(''));
  const rows = [...branches.map((b) => ({ id: b.id, name: b.name, city: b.city })), ...(unassigned ? [{ id: '', name: 'No branch', city: null }] : [])]
    .map((b) => ({ ...b, now: rowFor(b.id, cur), before: rowFor(b.id, prev) }));
  const sum = (k: 'active' | 'joined' | 'left' | 'collected' | 'overdue' | 'classes_held' | 'gst' | 'taxable', w: 'now' | 'before') => Math.round(rows.reduce((s, r) => s + (r[w][k] as number), 0) * 100) / 100;
  ok(res, { month, previous: prevMonth(month), branches: rows, totals: { now: { active: sum('active', 'now'), joined: sum('joined', 'now'), left: sum('left', 'now'), collected: sum('collected', 'now'), overdue: sum('overdue', 'now'), classes_held: sum('classes_held', 'now'), taxable: sum('taxable', 'now'), gst: sum('gst', 'now') },
    before: { active: sum('active', 'before'), joined: sum('joined', 'before'), left: sum('left', 'before'), collected: sum('collected', 'before'), overdue: sum('overdue', 'before'), classes_held: sum('classes_held', 'before') } }, branch_ids: ids });
}));

// ------------------------------------------------------------------ accounting exports
const LEDGERS = ['acct_income_ledger', 'acct_cash_ledger', 'acct_bank_ledger', 'acct_salary_ledger', 'acct_partner_ledger'] as const;
accounts.get('/accounting', read, wrap(async (req, res) => {
  const o = await queryOne(`SELECT ${LEDGERS.join(', ')} FROM organizations WHERE id = $1`, [orgIdOf(req)]);
  ok(res, Object.fromEntries(LEDGERS.map((k) => [k.replace('acct_', ''), o?.[k] ?? ''])));
}));
const ledger = z.string().trim().min(1).max(80).regex(/^[^<>&"]+$/, 'Do not use < > & or ".');
accounts.put('/accounting', requirePerm('org:manage'), wrap(async (req, res) => {
  const b = parse(z.object({ income_ledger: ledger, cash_ledger: ledger, bank_ledger: ledger, salary_ledger: ledger, partner_ledger: ledger }), req.body); const orgId = orgIdOf(req);
  await exec(`UPDATE organizations SET acct_income_ledger = $2, acct_cash_ledger = $3, acct_bank_ledger = $4, acct_salary_ledger = $5, acct_partner_ledger = $6 WHERE id = $1`, [orgId, b.income_ledger, b.cash_ledger, b.bank_ledger, b.salary_ledger, b.partner_ledger]);
  await audit({ orgId, actor: req.user, action: 'ops.accounting_ledgers', entityType: 'organization', entityId: orgId, next: b, req });
  ok(res, { saved: true });
}));

const xml = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' } as Record<string, string>)[c]!);
const csvCell = (v: unknown) => { const s = String(v ?? ''); const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
const csv = (head: string[], rows: unknown[][]) => [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
const ymd = (d: unknown) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const tallyDate = (d: unknown) => ymd(d).replace(/-/g, '');
type Entry = { ledger: string; amount: number; debit: boolean };
const voucher = (type: string, date: unknown, number: string, narration: string, entries: Entry[]) => `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${type}" ACTION="Create"><DATE>${tallyDate(date)}</DATE><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><VOUCHERNUMBER>${xml(number)}</VOUCHERNUMBER><NARRATION>${xml(narration)}</NARRATION>`
  + entries.map((e) => `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${xml(e.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${e.debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${(e.debit ? -e.amount : e.amount).toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`).join('') + `</VOUCHER></TALLYMESSAGE>`;
const envelope = (company: string, body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xml(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>${body}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>\n`;

accounts.get('/export', read, wrap(async (req, res) => {
  const orgId = orgIdOf(req);
  const b = parse(z.object({ kind: z.enum(['receipts', 'partner_invoices', 'payroll', 'gst_sales', 'expenses']), format: z.enum(['tally', 'zoho']), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }), req.query);
  if (b.from > b.to) throw badRequest('"From" must be before "to".');
  const o = await queryOne(`SELECT name, timezone, gst_legal_name, tally_sales_ledger, acct_expense_ledger, ${LEDGERS.join(', ')} FROM organizations WHERE id = $1`, [orgId]); const tz = o?.timezone || 'Asia/Kolkata';
  const from = zonedToUtc(b.from, '00:00', tz); const to = zonedToUtc(new Date(new Date(`${b.to}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10), '00:00', tz);
  const localDate = (d: unknown) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(String(d)));
  let body = ''; let rows = 0;
  if (b.kind === 'receipts') {
    const pays = await query(`SELECT p.receipt_no, p.paid_at, p.amount, p.refunded_amount, p.method, p.reference, l.full_name, l.learner_code FROM payments p JOIN learners l ON l.id = p.learner_id
       WHERE p.org_id = $1 AND p.status <> 'voided' AND p.paid_at >= $2 AND p.paid_at < $3 ORDER BY p.paid_at, p.receipt_no`, [orgId, from, to]);
    rows = pays.length;
    const cashOrBank = (m: string) => (m === 'cash' ? o!.acct_cash_ledger : o!.acct_bank_ledger);
    body = b.format === 'tally'
      ? envelope(o!.name, pays.map((p) => { const amt = Number(p.amount) - Number(p.refunded_amount); return voucher('Receipt', localDate(p.paid_at), p.receipt_no, `Fees from ${p.full_name} (${p.learner_code}) by ${p.method}${p.reference ? ` · ${p.reference}` : ''}`, [{ ledger: cashOrBank(p.method), amount: amt, debit: true }, { ledger: o!.acct_income_ledger, amount: amt, debit: false }]); }).join(''))
      : csv(['Payment Date', 'Payment Number', 'Customer Name', 'Amount', 'Payment Mode', 'Reference Number', 'Deposit To', 'Description'],
        pays.map((p) => [localDate(p.paid_at), p.receipt_no, p.full_name, (Number(p.amount) - Number(p.refunded_amount)).toFixed(2), p.method === 'bank_transfer' ? 'Bank Transfer' : p.method.charAt(0).toUpperCase() + p.method.slice(1), p.reference ?? '', cashOrBank(p.method), `Course fees (${p.learner_code})`]));
  } else if (b.kind === 'gst_sales') {
    // Phase 45: one Sales voucher per GST tax invoice — the family Dr the total; the fees ledger Cr the taxable value; Output CGST / SGST Cr the tax.
    const inv = (await query(`SELECT t.invoice_no, t.issued_at, t.buyer_name, t.sac, t.rate, t.taxable, t.cgst, t.sgst, t.igst, t.total, t.place_of_supply, p.receipt_no, l.full_name, l.learner_code
        FROM tax_invoices t JOIN payments p ON p.id = t.payment_id AND p.status <> 'voided' JOIN learners l ON l.id = t.learner_id
       WHERE t.org_id = $1 AND t.issued_at >= $2 AND t.issued_at < $3 ORDER BY t.fy, t.seq`, [orgId, from, to]));
    rows = inv.length; const sales = o!.tally_sales_ledger || o!.acct_income_ledger;
    body = b.format === 'tally'
      ? envelope(o!.gst_legal_name || o!.name, inv.map((i) => voucher('Sales', localDate(i.issued_at), i.invoice_no, `Fees for ${i.full_name} (${i.learner_code}), SAC ${i.sac}, receipt ${i.receipt_no}`,
          [{ ledger: i.buyer_name, amount: Number(i.total), debit: true }, { ledger: sales, amount: Number(i.taxable), debit: false },
            ...[['Output CGST', i.cgst], ['Output SGST', i.sgst], ['Output IGST', i.igst]].filter(([, v]) => Number(v) > 0).map(([l, v]) => ({ ledger: String(l), amount: Number(v), debit: false }))])).join(''))
      : csv(['Invoice Date', 'Invoice Number', 'Customer Name', 'Place of Supply', 'Item Name', 'SAC', 'Item Price', 'Item Tax %', 'CGST', 'SGST', 'IGST', 'Total', 'Account'],
        inv.map((i) => [localDate(i.issued_at), i.invoice_no, i.buyer_name, i.place_of_supply ?? '', `Course fees (${i.learner_code})`, i.sac, Number(i.taxable).toFixed(2), Number(i.rate), Number(i.cgst).toFixed(2), Number(i.sgst).toFixed(2), Number(i.igst).toFixed(2), Number(i.total).toFixed(2), sales]));
  } else if (b.kind === 'partner_invoices') {
    const inv = await query(`SELECT i.invoice_no, i.issued_on, i.due_date, i.amount_paise, i.status, i.period_label, i.students, a.title, p.name AS school FROM partner_invoices i JOIN partner_agreements a ON a.id = i.agreement_id JOIN demo_partners p ON p.id = a.partner_id
       WHERE i.org_id = $1 AND i.status <> 'void' AND i.issued_on >= $2 AND i.issued_on <= $3 ORDER BY i.issued_on, i.invoice_no`, [orgId, b.from, b.to]);
    rows = inv.length;
    body = b.format === 'tally'
      ? envelope(o!.name, inv.map((i) => voucher('Sales', i.issued_on, i.invoice_no, `${i.title} · ${i.period_label} · ${i.students} students`, [{ ledger: i.school, amount: Number(i.amount_paise) / 100, debit: true }, { ledger: o!.acct_partner_ledger, amount: Number(i.amount_paise) / 100, debit: false }])).join(''))
      : csv(['Invoice Date', 'Invoice Number', 'Customer Name', 'Due Date', 'Item Name', 'Item Desc', 'Quantity', 'Item Price', 'Account', 'Invoice Status'],
        inv.map((i) => [ymd(i.issued_on), i.invoice_no, i.school, ymd(i.due_date), i.title, i.period_label, i.students || 1, ((Number(i.amount_paise) / (i.students || 1)) / 100).toFixed(2), o!.acct_partner_ledger, i.status === 'paid' ? 'Closed' : 'Open']));
  } else if (b.kind === 'expenses') {
    // Phase 55: expenses entered in Operations → Expenses (Payment vouchers: the expense ledger, or one per category, against cash or bank)
    const ex = await query(`SELECT e.id, e.category, e.amount_paise, e.spent_on, e.paid_from, e.vendor, e.note, b.name AS branch FROM org_expenses e LEFT JOIN branches b ON b.id = e.branch_id
       WHERE e.org_id = $1 AND e.deleted_at IS NULL AND e.spent_on >= $2 AND e.spent_on <= $3 ORDER BY e.spent_on, e.created_at`, [orgId, b.from, b.to]);
    rows = ex.length;
    const led = (c: string) => o!.acct_expense_ledger || `${c[0]!.toUpperCase()}${c.slice(1)} expenses`;
    const what = (e: any) => [e.vendor, e.note, e.branch ? `Branch: ${e.branch}` : null].filter(Boolean).join(' · ') || e.category;
    body = b.format === 'tally'
      ? envelope(o!.name, ex.map((e, k) => voucher('Payment', ymd(e.spent_on), `EXP-${ymd(e.spent_on).replace(/-/g, '')}-${k + 1}`, what(e), [{ ledger: led(e.category), amount: Number(e.amount_paise) / 100, debit: true }, { ledger: e.paid_from === 'cash' ? o!.acct_cash_ledger : o!.acct_bank_ledger, amount: Number(e.amount_paise) / 100, debit: false }])).join(''))
      : csv(['Expense Date', 'Expense Account', 'Amount', 'Paid Through', 'Vendor', 'Reference#', 'Description'],
        ex.map((e, k) => [ymd(e.spent_on), led(e.category), (Number(e.amount_paise) / 100).toFixed(2), e.paid_from === 'cash' ? o!.acct_cash_ledger : o!.acct_bank_ledger, e.vendor ?? '', `EXP-${k + 1}`, what(e)]));
  } else {
    const lines = await query(`SELECT l.total_paise, l.paid_reference, r.month, r.paid_at, u.full_name FROM payroll_lines l JOIN payroll_runs r ON r.id = l.run_id JOIN users u ON u.id = l.teacher_user_id
       WHERE r.org_id = $1 AND r.status = 'paid' AND r.paid_at >= $2 AND r.paid_at < $3 AND l.total_paise > 0 ORDER BY r.paid_at, u.full_name`, [orgId, from, to]);
    rows = lines.length;
    body = b.format === 'tally'
      ? envelope(o!.name, lines.map((l, k) => voucher('Payment', localDate(l.paid_at), `PAY-${l.month}-${k + 1}`, `Trainer pay ${l.month}: ${l.full_name}${l.paid_reference ? ` · ${l.paid_reference}` : ''}`, [{ ledger: o!.acct_salary_ledger, amount: Number(l.total_paise) / 100, debit: true }, { ledger: o!.acct_bank_ledger, amount: Number(l.total_paise) / 100, debit: false }])).join(''))
      : csv(['Expense Date', 'Expense Account', 'Amount', 'Paid Through', 'Vendor', 'Reference#', 'Description'],
        lines.map((l) => [localDate(l.paid_at), o!.acct_salary_ledger, (Number(l.total_paise) / 100).toFixed(2), o!.acct_bank_ledger, l.full_name, l.paid_reference ?? '', `Trainer pay ${l.month}`]));
  }
  await audit({ orgId, actor: req.user, action: 'ops.accounts_exported', entityType: 'organization', entityId: orgId, next: { ...b, rows }, req });
  const name = `${b.kind}-${b.from}-to-${b.to}.${b.format === 'tally' ? 'xml' : 'csv'}`;
  res.setHeader('Content-Type', b.format === 'tally' ? 'application/xml; charset=utf-8' : 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`); res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('X-Rows', String(rows));
  res.send(body);
}));
