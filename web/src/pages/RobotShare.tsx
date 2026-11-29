import { useParams } from 'react-router-dom';
import { api } from '../api';
import { useFetch } from '../components/ui';
import { TopBar } from './DemoBooking';
import { KIKO, rupee, whenLabel } from './demoStyle';

/** Public page a parent chose to share: their child's robot, the workshop, the certificate, and an invite for friends. */
export default function RobotShare() {
  const { token = '' } = useParams();
  const q = useFetch(() => api.get(`/api/public/demo/share/${encodeURIComponent(token)}`).then((r) => r.data), [token]);
  const d = q.data;
  const shareText = d ? `${d.child_first_name} built a robot at ${d.organization}! 🤖 Book your child's workshop: ${d.invite.link}` : '';
  return (
    <div className="rkf v3">
      <TopBar name={d?.organization} />
      {q.error && !d && <main className="rk-wrap"><div className="rk-card" style={{ maxWidth: 560, margin: '24px auto', textAlign: 'center' }}><img src={KIKO} alt="" style={{ width: 110 }} /><h1 style={{ fontSize: 26 }}>This page is not available</h1><p className="rk-note">The family may have switched it off.</p></div></main>}
      {q.loading && !d && <main className="rk-wrap"><p className="rk-note">Loading…</p></main>}
      {d && <>
        <section className="rk-night">
          <div className="rk-inner" style={{ paddingBottom: 110 }}>
            <div>
              <span className="rk-eyebrow">🏆 {d.title} · {whenLabel(d.date)}</span>
              <h1><span className="rk-grad-text">{d.child_first_name}</span> built<br />a robot! 🎉</h1>
              <p className="lead">At {d.organization}, {d.child_first_name} assembled a robot, wired it up and coded it to move, all in one session.</p>
              <div className="rk-cta-row">
                <a className="rk-btn sun" href={d.invite.link}>Book your child's workshop{d.invite.friend_discount ? ` · ${rupee(d.invite.friend_discount)} off` : ''} →</a>
                <a className="rk-btn glass" href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noreferrer noopener">Share on WhatsApp</a>
              </div>
            </div>
            <div style={{ justifySelf: 'center', width: 'min(380px, 86vw)' }}>
              {d.photo_url
                ? <div className="rk-photo-frame"><img src={d.photo_url} alt={`The robot ${d.child_first_name} built`} /><span className="rk-photo-badge"><img src={KIKO} alt="" /> Built by {d.child_first_name}</span></div>
                : <div className="rk-stage"><div className="ring r2" /><div className="ring" /><img className="kiko" src={KIKO} alt="" /></div>}
            </div>
          </div>
          <svg className="rk-wave" viewBox="0 0 1440 70" preserveAspectRatio="none" aria-hidden><path d="M0 40 C 240 80 480 0 720 30 C 960 60 1200 10 1440 40 L1440 70 L0 70 Z" fill="#fff" /></svg>
        </section>
        {d.certificate && <section className="rk-section">
          <div className="rk-card" style={{ maxWidth: 720, margin: '0 auto', display: 'grid', gridTemplateColumns: 'auto 1fr auto', gap: 18, alignItems: 'center' }}>
            <div style={{ fontSize: 44 }}>📜</div>
            <div><h2 style={{ margin: 0, fontSize: 20 }}>Certificate of completion</h2><p className="rk-note" style={{ margin: '2px 0 0' }}>Verification code <b>{d.certificate.code}</b>. Anyone can check it.</p></div>
            <div className="rk-actions" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}><a className="rk-btn ghost sm" href={d.certificate.verify_url} target="_blank" rel="noreferrer noopener">Verify</a><a className="rk-btn primary sm" href={d.certificate.pdf_url} target="_blank" rel="noreferrer noopener">Download</a></div>
          </div>
        </section>}
        <section className="rk-final"><div className="inner">
          <img src={KIKO} alt="" />
          <div><h2>Your child can build one too</h2><p>A hands-on robot workshop at {d.organization}. {d.invite.friend_discount ? `Book with this link for ${rupee(d.invite.friend_discount)} off.` : 'Pick a time that suits you.'}</p></div>
          <a className="rk-btn sun" href={d.invite.link}>See the next sessions →</a>
        </div></section>
        <p className="rk-foot" style={{ paddingBottom: 40 }}>Shared by {d.child_first_name}'s family · {d.organization}</p>
      </>}
    </div>
  );
}
