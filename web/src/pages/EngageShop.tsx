import { useState } from 'react';
import { api, qs } from '../api';
import { useAuth } from '../auth';
import { Async, Badge, Empty, Field, Modal, Stat, Tabs, useAction, useFetch } from '../components/ui';
import { fmtDateTime, fmtMoney, fmtNum } from '../format';

/** Phase 43: Engage → Shop: orders, catalog, online stores and payment settings. */
const ST: Record<string, [string, string]> = { awaiting_payment: ['Awaiting payment', 'info'], cod: ['Cash on delivery', 'warn'], paid: ['Paid', 'ok'], fulfilled: ['Sent', 'ok'], cancelled: ['Cancelled', ''], expired: ['Link expired', 'bad'] };
const SRC: Record<string, string> = { manual: 'Team', whatsapp_cart: 'WhatsApp cart', api: 'API', shopify: 'Shopify', woocommerce: 'WooCommerce' };
const Status = ({ s }: { s: string }) => <Badge tone={ST[s]?.[1] ?? ''}>{ST[s]?.[0] ?? s}</Badge>;

export function ShopTab() {
  const { canAny } = useAuth(); const manage = canAny('engage:manage', 'engage:sales');
  const [tab, setTab] = useState<'orders' | 'catalog' | 'stores' | 'settings'>('orders');
  return <>
    <Tabs tabs={[{ id: 'orders' as const, label: 'Orders' }, { id: 'catalog' as const, label: 'Catalog' }, { id: 'stores' as const, label: 'Online stores' }, { id: 'settings' as const, label: 'Payments' }]} value={tab} onChange={setTab} />
    <div style={{ marginTop: 12 }}>{tab === 'orders' && <Orders manage={manage} />}{tab === 'catalog' && <Catalog manage={manage} />}{tab === 'stores' && <Stores manage={manage} />}{tab === 'settings' && <Payments manage={manage} />}</div>
  </>;
}

// ------------------------------------------------------------------ orders
function Orders({ manage }: { manage: boolean }) {
  const [status, setStatus] = useState(''); const [q, setQ] = useState(''); const [open, setOpen] = useState<string | null>(null); const [adding, setAdding] = useState(false);
  const d = useFetch(() => api.get(`/api/engage/shop/orders${qs({ status: status || undefined, q: q || undefined })}`).then((r) => r.data), [status, q]);
  return <>
    <Async q={d}>{(x: any) => <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 12 }}>
      <Stat label="Paid orders (30 days)" value={fmtNum(x.last30.paid)} /><Stat label="Confirmed revenue (30 days)" value={fmtMoney(x.last30.revenue)} sub="Payments the provider or store confirmed" />
      <Stat label="Awaiting payment" value={fmtNum(x.last30.awaiting)} /><Stat label="Cash on delivery, open" value={fmtNum(x.last30.cod)} /></div>}</Async>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12, alignItems: 'flex-end' }}>
      <Field label="Status"><select className="input" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">All</option>{Object.entries(ST).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <Field label="Search"><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Order no., phone or name" /></Field>
      <div style={{ flex: 1 }} />{manage && <button className="btn primary" onClick={() => setAdding(true)}>＋ New order</button>}</div>
    <div className="card"><Async q={d}>{(x: any) => !x.orders.length ? <Empty icon="🛒" title="No orders yet">Orders come from your team, WhatsApp carts, the API and your online store.</Empty> :
      <div className="table-wrap"><table className="t"><thead><tr><th>Order</th><th>Customer</th><th>Items</th><th className="right">Total</th><th>Status</th><th>From</th><th>Placed</th></tr></thead>
        <tbody>{x.orders.map((o: any) => <tr key={o.id} style={{ cursor: 'pointer' }} onClick={() => setOpen(o.id)}><td><b>{o.number}</b></td><td>{o.name ?? ''}<div className="small muted">{o.phone ?? ''}</div></td>
          <td className="small">{o.items.map((i: any) => `${i.name} × ${i.qty}`).join(', ')}</td><td className="right">{fmtMoney(o.total)}</td><td><Status s={o.status} /></td><td className="small">{SRC[o.source] ?? o.source}</td><td className="small">{fmtDateTime(o.created_at)}</td></tr>)}</tbody></table></div>}</Async></div>
    {open && <OrderView id={open} manage={manage} onClose={() => { setOpen(null); d.reload(); }} />}
    {adding && <NewOrder onClose={() => setAdding(false)} onSaved={(id) => { setAdding(false); d.reload(); setOpen(id); }} />}
  </>;
}
function OrderView({ id, manage, onClose }: { id: string; manage: boolean; onClose: () => void }) {
  const q = useFetch(() => api.get(`/api/engage/shop/orders/${id}`).then((r) => r.data), [id]); const { run, busy } = useAction();
  const act = (path: string, body: object, msg: string) => void run(async () => { const r = await api.post(`/api/engage/shop/orders/${id}/${path}`, body); q.reload(); return r; }, msg);
  return <Modal wide title="Order" onClose={onClose}><Async q={q}>{(o: any) => <>
    <div className="row wrap" style={{ gap: 8, alignItems: 'center', marginBottom: 8 }}><b style={{ fontSize: 18 }}>{o.number}</b><Status s={o.status} /><span className="muted small">{SRC[o.source] ?? o.source} · {fmtDateTime(o.created_at)}</span></div>
    <p style={{ margin: '0 0 8px' }}>{o.name ?? ''} {o.phone && <span className="muted">{o.phone}</span>}{o.address && <><br /><span className="small">{o.address}</span></>}</p>
    <div className="table-wrap"><table className="t"><thead><tr><th>Item</th><th>SKU</th><th className="right">Price</th><th className="right">Qty</th><th className="right">Amount</th></tr></thead>
      <tbody>{o.items.map((i: any, k: number) => <tr key={k}><td>{i.name}</td><td className="small"><code>{i.sku}</code></td><td className="right">{fmtMoney(i.price)}</td><td className="right">{i.qty}</td><td className="right">{fmtMoney(Number(i.price) * i.qty)}</td></tr>)}
        <tr><td colSpan={4} className="right"><b>Total</b></td><td className="right"><b>{fmtMoney(o.total)}</b></td></tr></tbody></table></div>
    {o.pay_url && o.status === 'awaiting_payment' && <div className="alert info" style={{ marginTop: 10, wordBreak: 'break-all' }}>Payment link ({o.gateway === 'cashfree' ? 'Cashfree' : 'Razorpay'}): <a href={o.pay_url} target="_blank" rel="noopener noreferrer">{o.pay_url}</a>{o.link_expires_at && <> · valid until {fmtDateTime(o.link_expires_at)}</>}</div>}
    {o.paid_at && <div className="alert ok" style={{ marginTop: 10 }}>Paid {fmtMoney(o.paid_amount)} on {fmtDateTime(o.paid_at)} — {o.paid_note}</div>}
    {manage && <div className="row wrap" style={{ gap: 6, marginTop: 12 }}>
      {o.status === 'awaiting_payment' && o.payment_method === 'link' && <button className="btn sm" disabled={busy} onClick={() => act('check', {}, 'Checked with the payment provider.')}>🔄 Check payment</button>}
      {['awaiting_payment', 'cod'].includes(o.status) && <button className="btn sm" disabled={busy || !o.window_open} title={o.window_open ? '' : 'More than 24 hours since they last wrote'} onClick={() => act('resend', {}, 'Sent on WhatsApp.')}>💬 Send again</button>}
      {o.status === 'cod' && <button className="btn sm primary" disabled={busy} onClick={() => { if (confirm(`Record ${fmtMoney(o.total)} cash collected for ${o.number}?`)) act('cod-collected', { amount: o.total }, 'Cash recorded.'); }}>💵 Cash collected</button>}
      {['paid', 'cod'].includes(o.status) && <button className="btn sm" disabled={busy} onClick={() => act('fulfil', {}, 'Marked as sent.')}>📦 Mark as sent</button>}
      {['awaiting_payment', 'cod', 'expired'].includes(o.status) && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Cancel ${o.number}? The payment link stops working and stock is returned.`)) act('cancel', {}, 'Order cancelled.'); }}>Cancel order</button>}
    </div>}
    {!o.window_open && ['awaiting_payment', 'cod'].includes(o.status) && <p className="small muted">They have not written in the last 24 hours, so WhatsApp only allows an approved template. Copy the link, or use a workflow on “An order is placed”.</p>}
    <h4 style={{ margin: '14px 0 6px' }}>History</h4>
    {o.events.map((e: any, k: number) => <div key={k} className="small" style={{ padding: '3px 0' }}><span className="muted">{fmtDateTime(e.at)}</span> · <b>{e.kind}</b> {e.detail}{e.by_name && <span className="muted"> — {e.by_name}</span>}</div>)}
  </>}</Async></Modal>;
}
function NewOrder({ onClose, onSaved }: { onClose: () => void; onSaved: (id: string) => void }) {
  const prods = useFetch(() => api.get('/api/engage/shop/products?active=1').then((r) => r.data as any[]), []);
  const settings = useFetch(() => api.get('/api/engage/shop/settings').then((r) => r.data), []);
  const [f, setF] = useState({ phone: '', name: '', address: '', payment: 'link' as 'link' | 'cod' }); const [items, setItems] = useState<{ product_id: string; qty: number }[]>([{ product_id: '', qty: 1 }]);
  const { run, busy } = useAction();
  const total = items.reduce((t, i) => t + Number(prods.data?.find((p) => p.id === i.product_id)?.price ?? 0) * i.qty, 0);
  const save = () => void run(async () => { const r = await api.post('/api/engage/shop/orders', { phone: f.phone, name: f.name || null, address: f.address || null, payment: f.payment, items: items.filter((i) => i.product_id) }); onSaved(r.data.id); return r; }, 'Order created.');
  return <Modal wide title="New order" onClose={onClose} footer={<><span className="muted" style={{ marginRight: 'auto' }}>Total {fmtMoney(total)} (catalog prices)</span><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.phone.replace(/\D/g, '').length < 10 || !items.some((i) => i.product_id)} onClick={save}>Create order</button></>}>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', gap: 12 }}>
      <Field label="WhatsApp number"><input className="input" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} placeholder="+91 98765 43210" /></Field>
      <Field label="Name (optional)"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
    </div>
    {items.map((it, k) => <div key={k} className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
      <Field label={k ? '' : 'Product'} className="grow"><select className="input" value={it.product_id} onChange={(e) => setItems(items.map((x, i) => (i === k ? { ...x, product_id: e.target.value } : x)))}><option value="">Choose…</option>{(prods.data ?? []).map((p) => <option key={p.id} value={p.id}>{p.name} — {fmtMoney(p.price)}{p.stock != null ? ` (${p.stock} left)` : ''}</option>)}</select></Field>
      <Field label={k ? '' : 'Qty'}><input className="input" type="number" min={1} style={{ width: 80 }} value={it.qty} onChange={(e) => setItems(items.map((x, i) => (i === k ? { ...x, qty: Math.max(1, Number(e.target.value) || 1) } : x)))} /></Field>
      {items.length > 1 && <button className="btn sm" onClick={() => setItems(items.filter((_, i) => i !== k))}>✕</button>}</div>)}
    <button className="btn sm" style={{ margin: '6px 0 12px' }} onClick={() => setItems([...items, { product_id: '', qty: 1 }])}>＋ Another product</button>
    <Field label="Payment"><div className="row wrap" style={{ gap: 14 }}>
      <label className="row" style={{ gap: 6 }}><input type="radio" checked={f.payment === 'link'} onChange={() => setF({ ...f, payment: 'link' })} /> Online payment link</label>
      <label className="row" style={{ gap: 6, opacity: settings.data?.cod_enabled ? 1 : 0.5 }}><input type="radio" disabled={!settings.data?.cod_enabled} checked={f.payment === 'cod'} onChange={() => setF({ ...f, payment: 'cod' })} /> Cash on delivery{!settings.data?.cod_enabled && ' (off in settings)'}</label></div></Field>
    <Field label="Delivery address (optional)"><textarea className="input" rows={2} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} /></Field>
    <p className="small muted" style={{ margin: 0 }}>If they wrote in the last 24 hours, the order and the payment link are sent to them on WhatsApp.</p>
  </Modal>;
}

// ------------------------------------------------------------------ catalog
function Catalog({ manage }: { manage: boolean }) {
  const [q, setQ] = useState(''); const d = useFetch(() => api.get(`/api/engage/shop/products${qs({ q: q || undefined })}`).then((r) => r.data as any[]), [q]);
  const [edit, setEdit] = useState<any | null>(null); const { run, busy } = useAction();
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12, alignItems: 'flex-end' }}><Field label="Search"><input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or SKU" /></Field>
      <p className="muted small" style={{ margin: 0, flex: 1 }}>Prices here are the only prices used for orders. Use the same SKU as the “content ID” in your Meta catalog so WhatsApp carts match.</p>
      {manage && <button className="btn primary" onClick={() => setEdit({})}>＋ Add product</button>}</div>
    <div className="card"><Async q={d}>{(rows) => !rows.length ? <Empty icon="📦" title="No products yet">Add products by hand, or connect your Shopify or WooCommerce store.</Empty> :
      <div className="table-wrap"><table className="t"><thead><tr><th>Product</th><th>SKU</th><th className="right">Price</th><th className="right">Stock</th><th>From</th><th /></tr></thead>
        <tbody>{rows.map((p) => <tr key={p.id} style={{ opacity: p.active ? 1 : 0.55 }}><td>{p.image_url && <img src={p.image_url} alt="" style={{ width: 28, height: 28, objectFit: 'cover', borderRadius: 6, verticalAlign: 'middle', marginRight: 8 }} />}<b>{p.name}</b>{!p.active && <> <Badge>Hidden</Badge></>}</td>
          <td className="small"><code>{p.sku}</code></td><td className="right">{fmtMoney(p.price)}</td><td className="right">{p.stock ?? '—'}</td><td className="small">{p.store ?? 'Added by hand'}</td>
          <td className="right" style={{ whiteSpace: 'nowrap' }}>{manage && <><button className="btn sm" onClick={() => setEdit(p)}>Edit</button> <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Delete ${p.name}? Past orders keep their copy.`)) void run(async () => { await api.del(`/api/engage/shop/products/${p.id}`); d.reload(); }, 'Deleted.'); }}>Delete</button></>}</td></tr>)}</tbody></table></div>}</Async></div>
    {edit && <ProductForm p={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); d.reload(); }} />}
  </>;
}
function ProductForm({ p, onClose, onSaved }: { p: any; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ sku: p.sku ?? '', name: p.name ?? '', price: p.price ?? '', stock: p.stock ?? '', description: p.description ?? '', image_url: p.image_url ?? '', url: p.url ?? '', active: p.active ?? true });
  const { run, busy } = useAction(); const set = (k: string, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  const body = () => ({ sku: f.sku, name: f.name, price: Number(f.price), stock: f.stock === '' ? null : Number(f.stock), description: f.description || null, image_url: f.image_url || null, url: f.url || null, active: f.active });
  return <Modal title={p.id ? `Edit ${p.name}` : 'Add product'} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.sku || f.name.length < 2 || !(Number(f.price) >= 1)} onClick={() => void run(async () => { const r = p.id ? await api.put(`/api/engage/shop/products/${p.id}`, body()) : await api.post('/api/engage/shop/products', body()); onSaved(); return r; }, 'Saved.')}>Save</button></>}>
    {p.source && p.source !== 'manual' && <div className="alert warn" style={{ marginBottom: 10 }}>This product comes from your online store. The next sync overwrites its name, price and stock.</div>}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 180px), 1fr))', gap: 12 }}>
      <Field label="Name"><input className="input" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
      <Field label="SKU"><input className="input" value={f.sku} onChange={(e) => set('sku', e.target.value.trim())} /></Field>
      <Field label="Price (₹)"><input className="input" type="number" min={1} step="0.01" value={f.price} onChange={(e) => set('price', e.target.value)} /></Field>
      <Field label="Stock" hint="Leave empty if you don't track it."><input className="input" type="number" min={0} value={f.stock} onChange={(e) => set('stock', e.target.value)} /></Field>
    </div>
    <Field label="Description"><textarea className="input" rows={3} value={f.description} onChange={(e) => set('description', e.target.value)} /></Field>
    <Field label="Image address (optional)"><input className="input" value={f.image_url} onChange={(e) => set('image_url', e.target.value)} placeholder="https://…" /></Field>
    <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.active} onChange={(e) => set('active', e.target.checked)} /> Available for orders</label>
  </Modal>;
}

// ------------------------------------------------------------------ stores and payments
function Stores({ manage }: { manage: boolean }) {
  const d = useFetch(() => api.get('/api/engage/shop/stores').then((r) => r.data as any[]), []); const [adding, setAdding] = useState(false); const { run, busy } = useAction();
  return <>
    <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}><p className="muted small" style={{ margin: 0, flex: 1 }}>Bring products in from your online store, and get its orders (with the customer's phone) so workflows can send WhatsApp updates.</p>
      {manage && <button className="btn primary" onClick={() => setAdding(true)}>＋ Connect a store</button>}</div>
    <Async q={d}>{(rows) => !rows.length ? <div className="card"><Empty icon="🏬" title="No online store connected">Connect Shopify (a custom app's Admin API token) or WooCommerce (a REST API key).</Empty></div> :
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 360px), 1fr))', gap: 12 }}>{rows.map((s) => <div key={s.id} className="card card-pad">
        <div className="row" style={{ gap: 8 }}><b style={{ flex: 1 }}>{s.name}</b><Badge tone="info">{s.kind === 'shopify' ? 'Shopify' : 'WooCommerce'}</Badge></div>
        <div className="small muted" style={{ wordBreak: 'break-all' }}>{s.base_url}</div>
        <div className="small" style={{ margin: '8px 0' }}>{fmtNum(s.products)} products · {s.last_sync_at ? `synced ${fmtDateTime(s.last_sync_at)}` : 'not synced yet'}</div>
        {s.last_error && <div className="alert bad small">{s.last_error}</div>}
        <div className="small"><b>Order webhook:</b> <code style={{ wordBreak: 'break-all' }}>{s.webhook_url}</code>{!s.has_webhook_secret && <div className="muted">Add a webhook secret when connecting to receive orders.</div>}</div>
        {manage && <div className="row wrap" style={{ gap: 6, marginTop: 10 }}><button className="btn sm" disabled={busy} onClick={() => void run(async () => { const r = await api.post(`/api/engage/shop/stores/${s.id}/sync`, {}); d.reload(); return r; }, 'Products synced.')}>🔄 Sync products</button>
          <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm(`Disconnect ${s.name}? Its products are hidden; past orders stay.`)) void run(async () => { await api.del(`/api/engage/shop/stores/${s.id}`); d.reload(); }, 'Disconnected.'); }}>Disconnect</button></div>}
      </div>)}</div>}</Async>
    {adding && <StoreForm onClose={() => setAdding(false)} onSaved={() => { setAdding(false); d.reload(); }} />}
  </>;
}
function StoreForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ kind: 'shopify', name: '', base_url: '', token: '', consumer_key: '', consumer_secret: '', webhook_secret: '' }); const { run, busy } = useAction();
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v.trim() }));
  return <Modal title="Connect an online store" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.name.length < 2 || !f.base_url} onClick={() => void run(async () => { const r = await api.post('/api/engage/shop/stores', { kind: f.kind, name: f.name, base_url: f.base_url, ...(f.kind === 'shopify' ? { token: f.token } : { consumer_key: f.consumer_key, consumer_secret: f.consumer_secret }), webhook_secret: f.webhook_secret || null }); onSaved(); return r; }, 'Store connected.')}>{busy ? 'Checking…' : 'Connect'}</button></>}>
    <Field label="Platform"><select className="input" value={f.kind} onChange={(e) => set('kind', e.target.value)}><option value="shopify">Shopify</option><option value="woocommerce">WooCommerce</option></select></Field>
    <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Robo Store" /></Field>
    <Field label="Store address" hint={f.kind === 'shopify' ? 'e.g. https://your-store.myshopify.com' : 'e.g. https://shop.example.com'}><input className="input" value={f.base_url} onChange={(e) => set('base_url', e.target.value)} /></Field>
    {f.kind === 'shopify' ? <Field label="Admin API access token" hint="From a custom app with read_products and read_orders."><input className="input" type="password" autoComplete="off" value={f.token} onChange={(e) => set('token', e.target.value)} /></Field>
      : <><Field label="Consumer key"><input className="input" type="password" autoComplete="off" value={f.consumer_key} onChange={(e) => set('consumer_key', e.target.value)} /></Field><Field label="Consumer secret"><input className="input" type="password" autoComplete="off" value={f.consumer_secret} onChange={(e) => set('consumer_secret', e.target.value)} /></Field></>}
    <Field label="Webhook secret (to receive orders)" hint={f.kind === 'shopify' ? 'The signing secret shown with your Shopify webhooks.' : 'The secret you set on the WooCommerce webhook.'}><input className="input" type="password" autoComplete="off" value={f.webhook_secret} onChange={(e) => set('webhook_secret', e.target.value)} /></Field>
  </Modal>;
}
function Payments({ manage }: { manage: boolean }) {
  const d = useFetch(() => api.get('/api/engage/shop/settings').then((r) => r.data), []); const { run, busy } = useAction(); const [gw, setGw] = useState<string | null>(null);
  return <Async q={d}>{(s: any) => <>
    <div className="card card-pad" style={{ marginBottom: 12 }}>
      <b>How customers pay</b>
      <SettingsForm s={s} manage={manage} onSaved={d.reload} />
    </div>
    <div className="card card-pad">
      <div className="row" style={{ gap: 8 }}><b style={{ flex: 1 }}>Payment gateways</b>{manage && <><button className="btn sm" onClick={() => setGw('razorpay')}>Connect Razorpay</button><button className="btn sm" onClick={() => setGw('cashfree')}>Connect Cashfree</button></>}</div>
      <p className="small muted">Your own account, so payments go straight to you. An order is marked paid only when the gateway confirms it (its signed webhook, or when you press “Check payment”).{s.server_razorpay && ' Without one, the Razorpay account set up on the server is used.'}</p>
      {!s.gateways.length ? <Empty compact icon="💳" title="No gateway connected" /> : <div className="table-wrap"><table className="t"><thead><tr><th>Gateway</th><th>Key</th><th>Webhook address (set this in the gateway)</th><th /></tr></thead>
        <tbody>{s.gateways.map((g: any) => <tr key={g.provider}><td><b>{g.provider === 'razorpay' ? 'Razorpay' : 'Cashfree'}</b>{g.sandbox && <> <Badge tone="warn">Sandbox</Badge></>}{s.gateway === g.provider && <> <Badge tone="ok">In use</Badge></>}</td><td className="small muted">{g.key_id}</td>
          <td className="small"><code style={{ wordBreak: 'break-all' }}>{g.webhook_url}</code><div className="muted">{g.provider === 'razorpay' ? 'Events: payment_link.paid, payment_link.expired, payment_link.cancelled' : 'Payment link events'}</div></td>
          <td className="right">{manage && s.gateway !== g.provider && <button className="btn sm danger" disabled={busy} onClick={() => { if (confirm('Remove this gateway?')) void run(async () => { await api.del(`/api/engage/shop/gateways/${g.provider}`); d.reload(); }, 'Removed.'); }}>Remove</button>}</td></tr>)}</tbody></table></div>}
    </div>
    {gw && <GatewayForm provider={gw} onClose={() => setGw(null)} onSaved={() => { setGw(null); d.reload(); }} />}
  </>}</Async>;
}
function SettingsForm({ s, manage, onSaved }: { s: any; manage: boolean; onSaved: () => void }) {
  const [f, setF] = useState({ gateway: s.gateway ?? '', cod_enabled: s.cod_enabled, cod_max: s.cod_max ?? '', link_hours: s.link_hours, order_prefix: s.order_prefix }); const { run, busy } = useAction();
  return <>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 200px), 1fr))', gap: 12, marginTop: 10 }}>
      <Field label="Online payments through"><select className="input" disabled={!manage} value={f.gateway} onChange={(e) => setF({ ...f, gateway: e.target.value })}><option value="">{s.server_razorpay ? "The server's Razorpay account" : 'Not set up'}</option>{s.gateways.map((g: any) => <option key={g.provider} value={g.provider}>Your {g.provider === 'razorpay' ? 'Razorpay' : 'Cashfree'} account</option>)}</select></Field>
      <Field label="Payment link valid for (hours)"><input className="input" type="number" min={1} max={720} disabled={!manage} value={f.link_hours} onChange={(e) => setF({ ...f, link_hours: Number(e.target.value) })} /></Field>
      <Field label="Order number prefix"><input className="input" disabled={!manage} value={f.order_prefix} onChange={(e) => setF({ ...f, order_prefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) })} /></Field>
      <Field label="Cash on delivery up to (₹, optional)"><input className="input" type="number" min={1} disabled={!manage || !f.cod_enabled} value={f.cod_max} onChange={(e) => setF({ ...f, cod_max: e.target.value })} /></Field>
    </div>
    <label className="row" style={{ gap: 6, margin: '4px 0 10px' }}><input type="checkbox" disabled={!manage} checked={f.cod_enabled} onChange={(e) => setF({ ...f, cod_enabled: e.target.checked })} /> Allow cash on delivery</label>
    {manage && <button className="btn primary" disabled={busy || !f.order_prefix} onClick={() => void run(async () => { await api.put('/api/engage/shop/settings', { gateway: f.gateway || null, cod_enabled: f.cod_enabled, cod_max: f.cod_max === '' ? null : Number(f.cod_max), link_hours: f.link_hours, order_prefix: f.order_prefix }); onSaved(); }, 'Saved.')}>Save</button>}
  </>;
}
function GatewayForm({ provider, onClose, onSaved }: { provider: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ key_id: '', secret: '', webhook_secret: '', sandbox: false }); const { run, busy } = useAction(); const rz = provider === 'razorpay';
  return <Modal title={`Connect ${rz ? 'Razorpay' : 'Cashfree'}`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || f.key_id.length < 6 || f.secret.length < 8 || (rz && f.webhook_secret.length < 6)} onClick={() => void run(async () => { await api.put('/api/engage/shop/gateways', { provider, ...f, webhook_secret: f.webhook_secret || null }); onSaved(); }, 'Gateway saved.')}>Save</button></>}>
    <Field label={rz ? 'Key id' : 'App id (client id)'}><input className="input" value={f.key_id} onChange={(e) => setF({ ...f, key_id: e.target.value.trim() })} /></Field>
    <Field label={rz ? 'Key secret' : 'Secret key'}><input className="input" type="password" autoComplete="off" value={f.secret} onChange={(e) => setF({ ...f, secret: e.target.value.trim() })} /></Field>
    {rz && <Field label="Webhook secret" hint="The secret you type when adding the webhook in Razorpay."><input className="input" type="password" autoComplete="off" value={f.webhook_secret} onChange={(e) => setF({ ...f, webhook_secret: e.target.value.trim() })} /></Field>}
    {!rz && <label className="row" style={{ gap: 6 }}><input type="checkbox" checked={f.sandbox} onChange={(e) => setF({ ...f, sandbox: e.target.checked })} /> Sandbox (test) account</label>}
    <p className="small muted">Stored encrypted. Only the server uses it, to create payment links and check payments.</p>
  </Modal>;
}
