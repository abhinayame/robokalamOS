import { useParams } from 'react-router-dom';
import { api } from '../api';
import { useFetch } from '../components/ui';
import { TopBar } from './DemoBooking';
import { KIKO, rupee } from './demoStyle';

/** Read-only page for a partner school: their booking link, QR code, and how many families came through it (counts only, no names). */
export default function PartnerReport() {
  const { token = '' } = useParams();
  const q = useFetch(() => api.get(`/api/public/demo/partner-report/${encodeURIComponent(token)}`).then((r) => r.data), [token]);
  const d = q.data;
  return (
    <div className="rkf v3">
      <TopBar name={d?.organization} />
      <main className="rk-wrap" style={{ maxWidth: 820 }}>
        {q.error && !d && <div className="rk-card"><div className="rk-alert bad">This report link is not valid.</div></div>}
        {d && <div className="rk-stack">
          <section className="rk-card" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 16, alignItems: 'center' }}>
            <img src={KIKO} alt="" style={{ width: 90 }} />
            <div><span className="rk-eyebrow">🏫 Partner school</span><h1 style={{ fontSize: 30, margin: '8px 0 2px' }}>{d.school}</h1><p className="rk-note" style={{ margin: 0 }}>Robot workshops with {d.organization}</p></div>
          </section>
          <section className="rk-card"><h2>Families from your school</h2>
            <div className="rk-trust" style={{ gridTemplateColumns: 'repeat(4, 1fr)', marginTop: 12 }}>
              {[['🎯', 'Interested', d.stats.families], ['🎟️', 'Booked a workshop', d.stats.booked], ['🤖', 'Attended', d.stats.attended], ['🎓', 'Joined a course', d.stats.enrolled]].map(([i, l, v]) => <div key={l as string} style={{ flexDirection: 'column', alignItems: 'flex-start' }}><i>{i}</i><b style={{ fontFamily: 'var(--rk-display)', fontSize: 28, color: 'var(--rk-ink)' }}>{v}</b><span>{l}</span></div>)}
            </div>
            {d.stats.demo_fees > 0 && <p className="rk-note" style={{ marginTop: 10 }}>Workshop fees paid: {rupee(d.stats.demo_fees)}</p>}
            <p className="rk-note" style={{ marginTop: 6 }}>Counts only. We never share children's or parents' names.</p>
          </section>
          <section className="rk-card" style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: 18, alignItems: 'center' }}>
            <img src={d.qr_url} alt="QR code for the booking link" style={{ width: 180, borderRadius: 16, border: '1px solid var(--rk-line)' }} />
            <div><h2>Share with parents</h2><p className="rk-sub">Print the QR code on a notice or circular, or share the link in your parents' WhatsApp group.</p>
              <div className="rk-summary" style={{ wordBreak: 'break-all', fontSize: 13.5 }}>{d.link}</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><a className="rk-btn wa sm" href={`https://wa.me/?text=${encodeURIComponent(`Robot workshop for our students at ${d.organization}: ${d.link}`)}`} target="_blank" rel="noreferrer noopener">Share on WhatsApp</a><a className="rk-btn ghost sm" href={d.qr_url} download="booking-qr.png">Download QR</a></div></div>
          </section>
        </div>}
      </main>
    </div>
  );
}
