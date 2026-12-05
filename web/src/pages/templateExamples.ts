/**
 * Ready-made WhatsApp templates for a robotics / STEM academy, written to Meta's template rules:
 * no variable at the very start or end, no two variables side by side, realistic sample values, Utility templates free of offers,
 * and Marketing templates that say how to stop. They only fill the New template form; nothing is sent until "Submit to Meta".
 * Values in {{n}} (names, dates, amounts) are filled in from real records when a message is sent; the samples are only for Meta's review.
 */
export type ExampleButton = { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; url?: string; phone_number?: string };
export interface TemplateExample {
  key: string; title: string; when: string;
  name: string; language: string; category: 'UTILITY' | 'MARKETING';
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
];
