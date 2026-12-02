import type { ReactNode } from 'react';
import { TopBar } from './DemoBooking';

/**
 * Public legal pages for os.robokalam.in: a privacy notice for the booking and messaging system, and data-deletion instructions
 * (the URL Meta asks for when a WhatsApp app is published). Company details match new.robokalam.com/privacy.
 */
const COMPANY = 'Robokalam Technologies Private Limited';
const EMAIL = 'info@robokalam.com';
const PHONES = ['+91 96662 87717', '+91 99492 79869'];
const OFFICE = 'T-Hub Phase 2, Hitec City, Hyderabad, Telangana, India';
const UPDATED = '2 December 2026';
const FULL_NOTICE = 'https://new.robokalam.com/privacy';

const Phones = () => <>{PHONES.map((p, i) => <span key={p}>{i ? ' or ' : ''}<a href={`tel:${p.replace(/\s/g, '')}`} style={{ whiteSpace: 'nowrap' }}>{p}</a></span>)}</>;
const mail = (subject: string) => `mailto:${EMAIL}?subject=${encodeURIComponent(subject)}`;

function Shell({ eyebrow, title, children }: { eyebrow: string; title: string; children: ReactNode }) {
  return (
    <div className="rkf v3">
      <TopBar name="Robokalam" />
      <main className="rk-wrap rk-legal" style={{ maxWidth: 820 }}>
        <article className="rk-card" style={{ lineHeight: 1.65 }}>
          <span className="rk-eyebrow">{eyebrow}</span>
          <h1 style={{ fontSize: 32, margin: '10px 0 4px' }}>{title}</h1>
          <p className="rk-note" style={{ marginTop: 0 }}>{COMPANY} · Last updated {UPDATED}</p>
          {children}
        </article>
        <p className="rk-foot" style={{ paddingBottom: 40 }}>
          <a href="/privacy">Privacy</a> · <a href="/data-deletion">Data deletion</a> · <a href={FULL_NOTICE}>Full privacy notice</a> · © 2026 {COMPANY}
        </p>
      </main>
    </div>
  );
}

const Contact = () => (
  <ul>
    <li>Email: <a href={mail('Privacy')}>{EMAIL}</a></li>
    <li>Phone: <Phones /> (Monday to Saturday, 9:00 to 19:00 IST)</li>
    <li>Office: {OFFICE}</li>
  </ul>
);

export function PrivacyPage() {
  return (
    <Shell eyebrow="🔒 Privacy" title="Privacy notice for Robokalam OS">
      <p>
        This notice covers <b>os.robokalam.in</b>, the system {COMPANY} ("Robokalam", "we") uses to take workshop bookings, run classes and
        send booking messages by email and WhatsApp. It sits alongside our main <a href={FULL_NOTICE}>privacy notice</a>, which applies
        in full. We are the Data Fiduciary under India's Digital Personal Data Protection Act, 2023.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li><b>Parent or guardian:</b> name, mobile number, email address (optional) and city or area.</li>
        <li><b>Child:</b> first name or full name, grade and school (optional). We never ask children for a phone number, email or address.</li>
        <li><b>Booking details:</b> the session booked, payments made and their status, attendance, and the trainer's short note about the session.</li>
        <li><b>Photos:</b> a photo of the robot your child built, if the trainer takes one. We photograph the robot, not faces.</li>
        <li><b>Messages:</b> the WhatsApp and email messages we send you, their delivery status, and any replies you send us.</li>
        <li><b>Advertising IDs:</b> if you arrived from an ad, the click ID from that ad, used only to measure which ads work. No names, numbers or emails are sent to ad platforms.</li>
      </ul>

      <h2>Why we use it</h2>
      <ul>
        <li>To confirm your booking, take payment, and send reminders before the session (the day before and about 2 hours before).</li>
        <li>To follow up after the session: a thank-you, the course we recommend, your child's certificate, and a short feedback request.</li>
        <li>To let you change or cancel your booking from your personal link.</li>
        <li>To answer your questions and keep records the law requires (such as invoices).</li>
      </ul>
      <p>We send news and offers only to adults who opted in. We do not sell, rent or trade personal data, and we do not show children targeted advertising.</p>

      <h2>WhatsApp messages</h2>
      <p>
        When you book, we send booking messages to the mobile number you gave us, using the WhatsApp Business Platform from Meta. Reply
        <b> STOP</b> at any time and we will stop sending you WhatsApp messages; reply <b>START</b> to receive them again. Your replies
        reach our team so we can help you.
      </p>

      <h2>Who we share it with</h2>
      <p>Only with service providers who help us run the service, under contract and only for that purpose:</p>
      <ul>
        <li>Meta (WhatsApp Business Platform) to deliver WhatsApp messages.</li>
        <li>Razorpay to take payments. We never see or store card numbers.</li>
        <li>Our email provider to deliver emails, and our hosting provider to run this system.</li>
      </ul>

      <h2>How long we keep it</h2>
      <p>
        Only as long as the purpose needs it, or as long as the law requires. Payment and invoice records are kept for the period tax law sets.
        When you ask us to delete your data, we hide it at once and erase it within 10 days, except records the law makes us keep. Backup
        copies are overwritten in the normal backup cycle.
      </p>

      <h2>Your rights</h2>
      <p>
        You can ask to see, correct or delete your data, or withdraw a consent, at any time. See <a href="/data-deletion">how to delete your data</a>.
        We may ask you to confirm your identity first, and we will tell you what we did.
      </p>

      <h2>Contact and grievances</h2>
      <p>For privacy questions, write with the subject "Privacy". For complaints, contact our Grievance Officer with the subject "Grievance".</p>
      <Contact />
    </Shell>
  );
}

export function DataDeletionPage() {
  return (
    <Shell eyebrow="🗑️ Your data" title="How to delete your data">
      <p>
        You can ask {COMPANY} to delete the personal data we hold about you and your child: details from a workshop booking, messages we
        sent you on WhatsApp or by email, and anything else in Robokalam OS (os.robokalam.in).
      </p>

      <h2>Ask us to delete your data</h2>
      <ol>
        <li>
          Email <a href={mail('Delete my data')}>{EMAIL}</a> with the subject <b>"Delete my data"</b>, or call <Phones />{' '}
          (Monday to Saturday, 9:00 to 19:00 IST).
        </li>
        <li>Tell us the <b>mobile number you booked with</b> and your <b>child's name</b>, so we can find your records.</li>
        <li>We may contact you on that number to confirm the request is really from you.</li>
      </ol>

      <h2>What happens next</h2>
      <ul>
        <li>We confirm we have received your request.</li>
        <li>We hide your data at once and stop all messages to you.</li>
        <li>We erase it within 10 days and tell you when it is done.</li>
        <li>
          We keep only what the law makes us keep, such as payment invoices for the period tax law sets. Backup copies are overwritten in the
          normal backup cycle.
        </li>
      </ul>

      <h2>Only want to stop messages?</h2>
      <p>
        Reply <b>STOP</b> to any WhatsApp message from us and we will stop sending WhatsApp messages to your number straight away. Reply{' '}
        <b>START</b> if you change your mind. Every marketing email has an unsubscribe link.
      </p>

      <h2>Parents with a Robokalam learning account</h2>
      <p>
        If your child is enrolled, you can also download or delete your child's data from your parent account. See our full{' '}
        <a href={FULL_NOTICE}>privacy notice</a>, or read <a href="/privacy">how Robokalam OS uses data</a>.
      </p>

      <h2>Contact</h2>
      <Contact />
    </Shell>
  );
}
