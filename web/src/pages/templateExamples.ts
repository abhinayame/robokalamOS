/**
 * Ready-made WhatsApp templates for a robotics / STEM academy, written to Meta's template rules:
 * no variable at the very start or end, no two variables side by side, realistic sample values, Utility templates free of offers,
 * and Marketing templates that say how to stop. They only fill the New template form; nothing is sent until "Submit to Meta".
 * Values in {{n}} (names, dates, amounts) are filled in from real records when a message is sent; the samples are only for Meta's review.
 */
export type ExampleButton = { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; url?: string; phone_number?: string };
export type ExampleGroup = 'admissions' | 'classes' | 'fees' | 'events' | 'growth' | 'security';
export interface TemplateExample {
  key: string; title: string; when: string;
  name: string; language: string; category: 'UTILITY' | 'MARKETING' | 'AUTHENTICATION';
  /** Where it sits in the gallery; worked out from the key when not given. */
  group?: ExampleGroup;
  /** AUTHENTICATION only: Meta writes the text; these are the two choices the school makes. */
  auth?: { security_note: boolean; code_expiry_minutes: number | null };
  /** Which part of Robokalam OS sends it, so the admin knows where to pick it afterwards. */
  usedBy?: string;
  header: { kind: 'NONE' | 'TEXT' | 'IMAGE' | 'VIDEO' | 'DOCUMENT'; text?: string };
  body: string; examples: string[]; footer?: string; buttons?: ExampleButton[];
}

export const TEMPLATE_EXAMPLES: TemplateExample[] = [
  // ---------------------------------------------------------------- admissions (utility)
  { key: 'demo_confirm', title: 'Demo class confirmed', when: 'Right after a parent books a free demo class',
    name: 'demo_class_confirmation', language: 'en', category: 'UTILITY', header: { kind: 'TEXT', text: 'Demo class confirmed 🤖' },
    body: "Hi {{1}}, your child's free robotics demo class at Robokalam is confirmed for {{2}} at {{3}}.\n\nPlease arrive 10 minutes early. Tap a button below to confirm or to change the time.",
    examples: ['Ravi', 'Saturday, 12 April', '10:00 AM'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'I will be there' }, { type: 'QUICK_REPLY', text: 'Change the time' }] },
  { key: 'demo_confirm_te', title: 'Demo class confirmed (Telugu)', when: 'The same confirmation for Telugu-speaking parents',
    name: 'demo_class_confirmation', language: 'te', category: 'UTILITY', header: { kind: 'NONE' },
    body: 'నమస్తే {{1}} గారు, Robokalam లో మీ పిల్లల ఉచిత రోబోటిక్స్ డెమో క్లాస్ {{2}} న {{3}} కి ఖరారైంది.\n\nదయచేసి 10 నిమిషాలు ముందుగా రండి. సమయం మార్చాలంటే కింది బటన్ నొక్కండి.',
    examples: ['రవి', 'శనివారం, 12 ఏప్రిల్', 'ఉదయం 10 గంటల'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'సరే, వస్తాము' }, { type: 'QUICK_REPLY', text: 'సమయం మార్చండి' }] },
  { key: 'demo_confirm_hi', title: 'Demo class confirmed (Hindi)', when: 'The same confirmation for Hindi-speaking parents',
    name: 'demo_class_confirmation', language: 'hi', category: 'UTILITY', header: { kind: 'NONE' },
    body: 'नमस्ते {{1}} जी, Robokalam में आपके बच्चे की मुफ़्त रोबोटिक्स डेमो क्लास {{2}} को {{3}} बजे पक्की हो गई है।\n\nकृपया 10 मिनट पहले पहुँचें। समय बदलना हो तो नीचे का बटन दबाएँ।',
    examples: ['रवि', 'शनिवार, 12 अप्रैल', 'सुबह 10'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'ठीक है, आएँगे' }, { type: 'QUICK_REPLY', text: 'समय बदलें' }] },
  { key: 'demo_reminder', title: 'Demo class reminder', when: 'The day before the demo class',
    name: 'demo_class_reminder', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hello {{1}}, a quick reminder that {{2}}'s robotics demo class is tomorrow at {{3}}.\n\nOur trainer is looking forward to meeting you both. Reply here if you have any questions.",
    examples: ['Lakshmi', 'Aarav', '10:00 AM at our Madhapur centre'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'See you tomorrow' }, { type: 'QUICK_REPLY', text: 'Need to reschedule' }] },
  { key: 'demo_followup', title: 'After the demo class', when: 'A few hours after the demo, to ask how it went',
    name: 'demo_class_feedback', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: 'Hi {{1}}, thank you for attending the robotics demo class with {{2}} today.\n\nHow did your child find it? Your answer helps our trainers. Tap a button below or reply with any questions about the course.',
    examples: ['Priya', 'Ishaan'], buttons: [{ type: 'QUICK_REPLY', text: 'Loved it' }, { type: 'QUICK_REPLY', text: 'Have questions' }, { type: 'QUICK_REPLY', text: 'Not for now' }] },
  { key: 'enrolment_welcome', title: 'Welcome after enrolment', when: 'When a child joins a batch',
    name: 'enrolment_welcome', language: 'en', category: 'UTILITY', header: { kind: 'TEXT', text: 'Welcome to Robokalam 🎉' },
    body: "Hi {{1}}, {{2}} is now enrolled in {{3}}.\n\nClasses start on {{4}}. We'll send the class timings and what to bring a day before. Reply here any time if you need help.",
    examples: ['Ravi', 'Aarav', 'Robotics Level 1 (Saturday batch)', 'Saturday, 19 April'], footer: 'Robokalam' },

  // ---------------------------------------------------------------- classes (utility)
  { key: 'class_moved', title: 'Class time changed', when: 'A class is rescheduled',
    name: 'class_schedule_change', language: 'en', category: 'UTILITY', header: { kind: 'TEXT', text: 'Class time changed' },
    body: "Hi {{1}}, {{2}}'s robotics class on {{3}} has moved to {{4}}.\n\nSorry for the change. Reply here if the new time does not work for you and we will help.",
    examples: ['Lakshmi', 'Aarav', 'Saturday, 19 April', 'Sunday, 20 April at 11:00 AM'], buttons: [{ type: 'QUICK_REPLY', text: 'Works for us' }, { type: 'QUICK_REPLY', text: 'Does not work' }] },
  { key: 'class_cancelled', title: 'Class cancelled', when: 'A class cannot take place (holiday, trainer leave)',
    name: 'class_cancelled_notice', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, {{2}}'s robotics class on {{3}} is cancelled because of {{4}}.\n\nA make-up class will be scheduled and we will share the date soon. Sorry for the inconvenience.",
    examples: ['Priya', 'Ishaan', 'Saturday, 26 April', 'a public holiday'] },
  { key: 'class_missed', title: 'Missed a class', when: 'A child was absent from class',
    name: 'class_missed_followup', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, we missed {{2}} in today's robotics class.\n\nWould you like the class notes or a make-up session? Tap a button below and our team will help.",
    examples: ['Lakshmi', 'Aarav'], buttons: [{ type: 'QUICK_REPLY', text: 'Send class notes' }, { type: 'QUICK_REPLY', text: 'Book a make-up class' }] },
  { key: 'progress_report', title: 'Progress report ready', when: 'The monthly or term report is ready',
    name: 'progress_report_ready', language: 'en', category: 'UTILITY', header: { kind: 'TEXT', text: 'Progress report' },
    body: "Hi {{1}}, {{2}}'s progress report for {{3}} is ready.\n\nIt covers the robots built, the skills learned and the trainer's notes. Tap below and we will send it here.",
    examples: ['Ravi', 'Aarav', 'March 2026'], buttons: [{ type: 'QUICK_REPLY', text: 'Send my report' }] },
  { key: 'certificate', title: 'Certificate ready', when: 'A child completes a level or course',
    name: 'course_completion_certificate', language: 'en', category: 'UTILITY', header: { kind: 'TEXT', text: 'Congratulations! 🏆' },
    body: "Hi {{1}}, {{2}} has completed {{3}} at Robokalam.\n\nThe certificate is ready. You can collect it at the centre, or reply here and we will send a digital copy.",
    examples: ['Priya', 'Ishaan', 'Robotics Level 1'], buttons: [{ type: 'QUICK_REPLY', text: 'Send digital copy' }] },
  { key: 'ptm', title: 'Parent–trainer meeting', when: 'Inviting a parent to discuss progress',
    name: 'parent_trainer_meeting', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, {{2}}'s trainer would like to meet you on {{3}} to talk about progress and next steps.\n\nThe meeting takes about 15 minutes. Please confirm or ask for another time.",
    examples: ['Lakshmi', 'Aarav', 'Saturday, 3 May at 12:30 PM'], buttons: [{ type: 'QUICK_REPLY', text: 'Confirm' }, { type: 'QUICK_REPLY', text: 'Another time' }] },

  // ---------------------------------------------------------------- fees (utility)
  { key: 'fee_due', title: 'Fee due reminder', when: 'A few days before a fee or instalment is due',
    name: 'fee_payment_reminder', language: 'en', category: 'UTILITY', header: { kind: 'TEXT', text: 'Fee reminder' },
    body: 'Hi {{1}}, this is a reminder that the fee of {{2}} for {{3}} is due on {{4}}.\n\nYou can pay at the centre or reply here for a payment link. Please ignore this message if you have already paid.',
    examples: ['Ravi', 'Rs 4,500', "Aarav's Robotics Level 1 (April)", '5 April'], footer: 'Robokalam accounts', buttons: [{ type: 'QUICK_REPLY', text: 'Send payment link' }, { type: 'QUICK_REPLY', text: 'Already paid' }] },
  { key: 'fee_received', title: 'Payment received', when: 'After a payment is confirmed',
    name: 'payment_received_receipt', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: 'Hi {{1}}, we have received your payment of {{2}} for {{3}}.\n\nReceipt number: {{4}}. Thank you for learning with Robokalam!',
    examples: ['Ravi', 'Rs 4,500', "Aarav's Robotics Level 1 (April)", 'RK-2026-0142'], footer: 'Robokalam accounts' },

  // ---------------------------------------------------------------- growth (marketing: needs opt-in)
  { key: 'summer_camp', title: 'Summer camp announcement', when: 'Announcing a holiday camp (with a poster)',
    name: 'summer_camp_announcement', language: 'en', category: 'MARKETING', header: { kind: 'IMAGE' },
    body: "Hi {{1}}! 🤖 Robokalam's summer robotics camp starts on {{2}}.\n\nChildren aged 8 to 16 build and program real robots over {{3}}. Seats are limited. Tap below to reserve a seat or to know more.",
    examples: ['Lakshmi', '1 May', '10 fun-filled days'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'QUICK_REPLY', text: 'Reserve a seat' }, { type: 'QUICK_REPLY', text: 'Tell me more' }, { type: 'QUICK_REPLY', text: 'Stop' }] },
  { key: 'new_batch', title: 'New batch starting', when: 'Inviting interested parents to a new batch',
    name: 'new_batch_launch', language: 'en', category: 'MARKETING', header: { kind: 'TEXT', text: 'New batch starting soon' },
    body: 'Hello {{1}}, a new {{2}} batch starts on {{3}} at our {{4}} centre.\n\nSmall groups, hands-on robot kits and a certificate at the end. Would you like a free demo class first?',
    examples: ['Priya', 'Coding with Arduino', 'Monday, 5 May', 'Madhapur'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'QUICK_REPLY', text: 'Book a free demo' }, { type: 'QUICK_REPLY', text: 'Share the details' }, { type: 'QUICK_REPLY', text: 'Stop' }] },
  { key: 'next_level', title: 'Next level / renewal', when: 'A child is close to finishing a level',
    name: 'next_level_invitation', language: 'en', category: 'MARKETING', header: { kind: 'NONE' },
    body: "Hi {{1}}, {{2}} is about to finish {{3}}. Well done!\n\nThe next level, {{4}}, starts soon and covers sensors, automation and a final project. Shall we reserve a seat?",
    examples: ['Ravi', 'Aarav', 'Robotics Level 1', 'Robotics Level 2'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'QUICK_REPLY', text: 'Reserve a seat' }, { type: 'QUICK_REPLY', text: 'Talk to a counsellor' }, { type: 'QUICK_REPLY', text: 'Stop' }] },
  { key: 'referral', title: 'Refer a friend', when: 'Asking happy parents to refer friends',
    name: 'referral_invitation', language: 'en', category: 'MARKETING', header: { kind: 'NONE' },
    body: "Hi {{1}}, thank you for being part of the Robokalam family!\n\nInvite a friend for a free robotics demo class. When they join, you get {{2}} off your next term's fee. Tap below to get your invite link.",
    examples: ['Lakshmi', 'Rs 500'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'QUICK_REPLY', text: 'Get my invite link' }, { type: 'QUICK_REPLY', text: 'Stop' }] },
  { key: 'workshop', title: 'Weekend workshop', when: 'Inviting families to a weekend workshop or open day',
    name: 'weekend_workshop_invite', language: 'en', category: 'MARKETING', header: { kind: 'TEXT', text: 'Weekend robotics workshop' },
    body: 'Hello {{1}}, join our hands-on {{2}} workshop on {{3}}.\n\nChildren build a working project and take it home. Parents are welcome to watch. Reply to book a spot.',
    examples: ['Priya', 'Build your own line-following robot', 'Sunday, 11 May, 10 AM to 1 PM'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'QUICK_REPLY', text: 'Book a spot' }, { type: 'QUICK_REPLY', text: 'Stop' }] },
  // ---------------------------------------------------------------- Phase 45 additions
  // admissions
  { key: 'demo_held_pay', title: 'Demo seat held, payment pending', when: 'A parent picked a demo time but has not paid yet', group: 'admissions', usedBy: 'Unfinished-booking reminder',
    name: 'demo_booking_pending_payment', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, the demo class seat you picked for {{2}} is still held for you until {{3}}.\n\nTo confirm it, please complete the payment using the button below. If the time no longer suits you, just reply here.",
    examples: ['Ravi', 'Saturday, 12 April at 10:00 AM', '6:30 PM today'], footer: 'Robokalam', buttons: [{ type: 'URL', text: 'Complete payment', url: 'https://rzp.io/i/{{1}}' }] },
  { key: 'enquiry_received', title: 'Enquiry received', when: 'Right after a parent fills the website or ad form', group: 'admissions',
    name: 'enquiry_acknowledgement', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: 'Hi {{1}}, thank you for your enquiry about {{2}} at Robokalam.\n\nOur counsellor will call you within one working day. You can also reply here with your questions or a good time to call.',
    examples: ['Priya', 'robotics classes for a 9-year-old'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'Call me today' }, { type: 'QUICK_REPLY', text: 'Book a demo class' }] },
  { key: 'demo_missed', title: 'Missed the demo class', when: 'The child did not come for the booked demo', group: 'admissions',
    name: 'demo_class_missed', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, we missed {{2}} at the demo class today.\n\nNo problem at all. Would you like to pick another time? Tap below and we'll share the open slots.",
    examples: ['Lakshmi', 'Aarav'], buttons: [{ type: 'QUICK_REPLY', text: 'Pick another time' }, { type: 'QUICK_REPLY', text: 'Not now' }] },
  { key: 'demo_confirm_ta', title: 'Demo class confirmed (Tamil)', when: 'The confirmation for Tamil-speaking parents', group: 'admissions',
    name: 'demo_class_confirmation', language: 'ta', category: 'UTILITY', header: { kind: 'NONE' },
    body: 'வணக்கம் {{1}}, Robokalam-இல் உங்கள் குழந்தையின் இலவச ரோபோட்டிக்ஸ் டெமோ வகுப்பு {{2}} அன்று {{3}} மணிக்கு உறுதி செய்யப்பட்டது.\n\nதயவுசெய்து 10 நிமிடம் முன்னதாக வாருங்கள். நேரத்தை மாற்ற கீழே உள்ள பொத்தானை அழுத்தவும்.',
    examples: ['ரவி', 'சனிக்கிழமை, 12 ஏப்ரல்', 'காலை 10'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'சரி, வருகிறோம்' }, { type: 'QUICK_REPLY', text: 'நேரத்தை மாற்று' }] },
  { key: 'demo_confirm_kn', title: 'Demo class confirmed (Kannada)', when: 'The confirmation for Kannada-speaking parents', group: 'admissions',
    name: 'demo_class_confirmation', language: 'kn', category: 'UTILITY', header: { kind: 'NONE' },
    body: 'ನಮಸ್ಕಾರ {{1}}, Robokalam ನಲ್ಲಿ ನಿಮ್ಮ ಮಗುವಿನ ಉಚಿತ ರೋಬೋಟಿಕ್ಸ್ ಡೆಮೊ ತರಗತಿ {{2}} ರಂದು {{3}} ಗಂಟೆಗೆ ಖಚಿತವಾಗಿದೆ.\n\nದಯವಿಟ್ಟು 10 ನಿಮಿಷ ಮುಂಚಿತವಾಗಿ ಬನ್ನಿ. ಸಮಯ ಬದಲಿಸಲು ಕೆಳಗಿನ ಬಟನ್ ಒತ್ತಿ.',
    examples: ['ರವಿ', 'ಶನಿವಾರ, 12 ಏಪ್ರಿಲ್', 'ಬೆಳಿಗ್ಗೆ 10'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'ಸರಿ, ಬರುತ್ತೇವೆ' }, { type: 'QUICK_REPLY', text: 'ಸಮಯ ಬದಲಿಸಿ' }] },

  // classes
  { key: 'holiday_notice', title: 'Holiday / centre closed', when: 'The centre is closed for a holiday or event (one variable: the notice)', group: 'classes', usedBy: 'Holiday calendar notice',
    name: 'centre_closure_notice', language: 'en', category: 'UTILITY', header: { kind: 'TEXT', text: 'Centre closed' },
    body: 'Dear parent, please note this update about your child\'s classes:\n\n{{1}}\n\nReply here if you have any questions.',
    examples: ['Our Madhapur centre is closed from 14 to 16 January for Sankranti. Saturday classes move to 18 January at the same time.'], footer: 'Robokalam' },
  { key: 'makeup_booked', title: 'Make-up class booked', when: 'A make-up class is confirmed after a missed or skipped class', group: 'classes', usedBy: 'Reschedule on WhatsApp',
    name: 'makeup_class_confirmed', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, {{2}}'s make-up class is booked for {{3}} with the {{4}} batch.\n\nPlease reply here if the time does not suit you.",
    examples: ['Priya', 'Ishaan', 'Wednesday, 23 April at 5:00 PM', 'Robotics Level 1 (weekday)'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'Thanks, noted' }, { type: 'QUICK_REPLY', text: 'Need another time' }] },
  { key: 'online_class_link', title: 'Online class link', when: 'Before an online class starts', group: 'classes',
    name: 'online_class_link', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, {{2}}'s online robotics class starts at {{3}} today.\n\nUse the button below to join a few minutes early and keep the robotics kit nearby.",
    examples: ['Lakshmi', 'Aarav', '5:00 PM'], footer: 'Robokalam', buttons: [{ type: 'URL', text: 'Join the class', url: 'https://meet.google.com/{{1}}' }] },
  { key: 'attendance_low', title: 'Attendance has dropped', when: 'A child has missed several classes in a row', group: 'classes',
    name: 'attendance_check_in', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, {{2}} has missed the last {{3}} robotics classes and we wanted to check that all is well.\n\nIf the timing is difficult, we can suggest another batch or a make-up class. Just reply here.",
    examples: ['Ravi', 'Aarav', '3'], buttons: [{ type: 'QUICK_REPLY', text: 'Suggest another batch' }, { type: 'QUICK_REPLY', text: 'All fine, thanks' }] },
  { key: 'kit_ready', title: 'Robotics kit ready', when: 'The child\'s kit is ready to collect or has been sent', group: 'classes',
    name: 'robotics_kit_ready', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, {{2}}'s robotics kit is ready. {{3}}\n\nPlease keep it safe and bring it to every class.",
    examples: ['Priya', 'Ishaan', 'You can collect it from the front desk on your next visit.'], footer: 'Robokalam' },

  // fees
  { key: 'autopay_setup', title: 'Set up fee autopay', when: 'Sharing the UPI AutoPay / e-mandate approval link', group: 'fees', usedBy: 'Fee autopay',
    name: 'fee_autopay_setup', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, as requested, here is the link to set up automatic payment of {{2}}'s fee of {{3}} per {{4}}.\n\nYou approve it once in your UPI or bank app and can cancel it any time.",
    examples: ['Lakshmi', 'Aarav', 'Rs 2,500', 'month'], footer: 'Payments by Razorpay', buttons: [{ type: 'URL', text: 'Approve autopay', url: 'https://rzp.io/i/{{1}}' }] },
  { key: 'autopay_failed', title: 'Autopay did not go through', when: 'Razorpay reports a failed or halted mandate charge', group: 'fees',
    name: 'fee_autopay_failed', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, this month's automatic fee payment of {{2}} for {{3}} did not go through.\n\nNo money was taken. You can pay using the button below or reply here and we will help.",
    examples: ['Ravi', 'Rs 2,500', 'Aarav'], buttons: [{ type: 'URL', text: 'Pay now', url: 'https://rzp.io/i/{{1}}' }, { type: 'QUICK_REPLY', text: 'Talk to the team' }] },
  { key: 'proof_received', title: 'Payment screenshot received', when: 'A parent sent a payment screenshot that is being checked', group: 'fees', usedBy: 'Payment screenshots',
    name: 'payment_proof_received', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: 'Hi {{1}}, thank you for sending the payment details for {{2}}.\n\nOur accounts team will check it with the bank and send the receipt here, usually within one working day.',
    examples: ['Priya', 'Ishaan'], footer: 'Robokalam' },
  { key: 'fee_overdue', title: 'Fee overdue', when: 'An instalment is past its due date', group: 'fees',
    name: 'fee_overdue_reminder', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: "Hi {{1}}, {{2}}'s fee of {{3}} was due on {{4}} and is still pending.\n\nPlease pay using the button below, or reply here if you have already paid or need more time.",
    examples: ['Lakshmi', 'Aarav', 'Rs 6,000', '5 April'], buttons: [{ type: 'URL', text: 'Pay now', url: 'https://rzp.io/i/{{1}}' }, { type: 'QUICK_REPLY', text: 'Already paid' }] },
  { key: 'invoice_ready', title: 'GST invoice ready', when: 'A tax invoice is issued for a payment', group: 'fees', usedBy: 'GST invoices',
    name: 'tax_invoice_ready', language: 'en', category: 'UTILITY', header: { kind: 'DOCUMENT' },
    body: 'Hi {{1}}, the tax invoice {{2}} for your payment of {{3}} is attached.\n\nPlease keep it for your records.',
    examples: ['Ravi', 'RK/2627/0042', 'Rs 11,800'], footer: 'Robokalam' },

  // events
  { key: 'event_registered', title: 'Competition registration confirmed', when: 'A team is registered for a competition or event', group: 'events', usedBy: 'Competitions and events',
    name: 'event_registration_confirmed', language: 'en', category: 'UTILITY', header: { kind: 'TEXT', text: 'You are registered 🏁' },
    body: 'Hi {{1}}, {{2}} is registered for {{3}} on {{4}}.\n\nWe will send the reporting time and what to bring a day before.',
    examples: ['Lakshmi', 'Team Robo Rangers', 'the Inter-school Line Follower Challenge', 'Saturday, 17 May'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'Got it' }] },
  { key: 'event_reminder', title: 'Event tomorrow', when: 'The day before a competition or event', group: 'events', usedBy: 'Competitions and events',
    name: 'event_day_reminder', language: 'en', category: 'UTILITY', header: { kind: 'NONE' },
    body: 'Hi {{1}}, a reminder that {{2}} is tomorrow. Please report at {{3}}.\n\nCarry the robot, charged batteries and the school ID card. All the best to the team!',
    examples: ['Priya', 'the Inter-school Line Follower Challenge', '8:30 AM at Hall B, HITEX'], footer: 'Robokalam', buttons: [{ type: 'QUICK_REPLY', text: 'We will be there' }, { type: 'QUICK_REPLY', text: 'Cannot make it' }] },
  { key: 'event_result', title: 'Event results and certificate', when: 'Results are out and certificates are ready', group: 'events',
    name: 'event_results_certificate', language: 'en', category: 'UTILITY', header: { kind: 'TEXT', text: 'Results are out 🏆' },
    body: 'Hi {{1}}, the results of {{2}} are out. {{3}}\n\nThe participation certificate is ready. Tap below and we will send it here.',
    examples: ['Ravi', 'the Line Follower Challenge', 'Team Robo Rangers won 2nd place. Congratulations!'], buttons: [{ type: 'QUICK_REPLY', text: 'Send certificate' }] },
  { key: 'competition_invite', title: 'Competition announcement', when: 'Inviting families to register for a competition', group: 'events',
    name: 'competition_announcement', language: 'en', category: 'MARKETING', header: { kind: 'IMAGE' },
    body: 'Hi {{1}}, registrations are open for {{2}} on {{3}}.\n\nTeams of 2 to 4 children build and race their own robots. Places are limited, so register early.',
    examples: ['Lakshmi', 'the Robokalam Robo Race 2026', 'Sunday, 8 June'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'URL', text: 'Register now', url: 'https://os.robokalam.in/events/{{1}}' }, { type: 'QUICK_REPLY', text: 'Stop' }] },

  // growth
  { key: 'review_request', title: 'Ask for a Google review', when: 'A few weeks after joining, when the family is happy', group: 'growth',
    name: 'google_review_request', language: 'en', category: 'MARKETING', header: { kind: 'NONE' },
    body: "Hi {{1}}, we hope {{2}} is enjoying the robotics classes!\n\nWould you take a minute to share your experience on Google? It helps other parents find us.",
    examples: ['Priya', 'Ishaan'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'URL', text: 'Write a review', url: 'https://search.google.com/local/writereview?placeid={{1}}' }, { type: 'QUICK_REPLY', text: 'Stop' }] },
  { key: 'win_back', title: 'We miss you', when: 'A family left a few months ago', group: 'growth',
    name: 'win_back_invitation', language: 'en', category: 'MARKETING', header: { kind: 'NONE' },
    body: "Hi {{1}}, it's been a while since {{2}} was at Robokalam and we miss having them in class.\n\nOur new {{3}} batch starts soon. Would you like a free class to try it?",
    examples: ['Ravi', 'Aarav', 'Arduino and IoT'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'QUICK_REPLY', text: 'Book a free class' }, { type: 'QUICK_REPLY', text: 'Stop' }] },
  { key: 'sibling', title: 'Sibling offer', when: 'Families with a younger child who might join', group: 'growth',
    name: 'sibling_offer', language: 'en', category: 'MARKETING', header: { kind: 'NONE' },
    body: "Hi {{1}}, thank you for trusting us with {{2}}'s learning.\n\nBrothers and sisters get {{3}} off the course fee this term. Reply to book a free demo class for them.",
    examples: ['Lakshmi', 'Aarav', '10%'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'QUICK_REPLY', text: 'Book a demo' }, { type: 'QUICK_REPLY', text: 'Stop' }] },
  { key: 'festival', title: 'Festival greeting', when: 'Festival wishes with a small offer (needs opt-in)', group: 'growth',
    name: 'festival_greeting', language: 'en', category: 'MARKETING', header: { kind: 'IMAGE' },
    body: 'Happy {{1}} from all of us at Robokalam, {{2}}!\n\nThis week, new admissions get a free robotics starter kit. Reply to know more.',
    examples: ['Diwali', 'Priya'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'QUICK_REPLY', text: 'Tell me more' }, { type: 'QUICK_REPLY', text: 'Stop' }] },
  { key: 'open_house', title: 'Open house / science fair', when: 'Inviting families to see the children\'s projects', group: 'growth',
    name: 'open_house_invite', language: 'en', category: 'MARKETING', header: { kind: 'TEXT', text: 'You are invited 🤖' },
    body: 'Hi {{1}}, come and see the robots our students have built at the Robokalam open house on {{2}}.\n\nEntry is free and friends are welcome. Reply to tell us how many will come.',
    examples: ['Ravi', 'Sunday, 22 June, 11 AM to 2 PM'], footer: 'Reply STOP to stop these messages', buttons: [{ type: 'QUICK_REPLY', text: 'We will come' }, { type: 'QUICK_REPLY', text: 'Stop' }] },

  // security
  { key: 'login_code', title: 'Sign-in code (OTP)', when: 'Parents signing in to the parent app with WhatsApp', group: 'security', usedBy: 'Sign in with WhatsApp',
    name: 'parent_login_code', language: 'en', category: 'AUTHENTICATION', header: { kind: 'NONE' },
    body: '{{1}} is your verification code. For your security, do not share this code.', examples: ['482913'], footer: 'This code expires in 10 minutes.',
    buttons: [{ type: 'QUICK_REPLY', text: 'Copy code' }], auth: { security_note: true, code_expiry_minutes: 10 } },
];

const GROUP_OF: Record<string, ExampleGroup> = {
  demo_confirm: 'admissions', demo_confirm_te: 'admissions', demo_confirm_hi: 'admissions', demo_reminder: 'admissions', demo_followup: 'admissions', enrolment_welcome: 'admissions',
  class_moved: 'classes', class_cancelled: 'classes', class_missed: 'classes', progress_report: 'classes', certificate: 'classes', ptm: 'classes',
  fee_due: 'fees', fee_received: 'fees', summer_camp: 'events', workshop: 'events', new_batch: 'growth', next_level: 'growth', referral: 'growth',
};
export const groupOf = (e: TemplateExample): ExampleGroup => e.group ?? GROUP_OF[e.key] ?? (e.category === 'MARKETING' ? 'growth' : 'classes');
export const GROUPS: { id: ExampleGroup; label: string; icon: string; blurb: string }[] = [
  { id: 'admissions', label: 'Admissions', icon: '🎯', blurb: 'Enquiries, demo classes and joining' },
  { id: 'classes', label: 'Classes', icon: '📚', blurb: 'Schedules, attendance, reports and holidays' },
  { id: 'fees', label: 'Fees', icon: '💳', blurb: 'Reminders, autopay, receipts and invoices' },
  { id: 'events', label: 'Events', icon: '🏆', blurb: 'Competitions, camps and workshops' },
  { id: 'growth', label: 'Growth', icon: '🌱', blurb: 'Referrals, renewals, reviews and offers' },
  { id: 'security', label: 'Sign-in', icon: '🔐', blurb: 'One-time codes for the parent app' },
];
