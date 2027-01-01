/**
 * Phase 63: Hindi and Telugu for the staff menu and page titles. Each person picks it in My preferences; it is saved on
 * their account and kept in this browser. Anything not in the table shows in English, never as a blank.
 */
export type StaffLang = 'en' | 'hi' | 'te';
const KEY = 'rk_ui_lang';
export function staffLang(): StaffLang {
  try { const v = localStorage.getItem(KEY); if (v === 'hi' || v === 'te') return v; } catch { /* storage blocked */ }
  return 'en';
}
export function setStaffLang(l: StaffLang) { try { localStorage.setItem(KEY, l); } catch { /* storage blocked */ } }

// [English, Hindi, Telugu]
const ROWS: [string, string, string][] = [
  // menu groups
  ['Overview', 'अवलोकन', 'అవలోకనం'], ['Learners', 'विद्यार्थी', 'విద్యార్థులు'], ['Batches', 'बैच', 'బ్యాచ్‌లు'], ['Classroom', 'कक्षा', 'తరగతి గది'],
  ['My learning', 'मेरी पढ़ाई', 'నా అభ్యాసం'], ['Certificates', 'प्रमाणपत्र', 'సర్టిఫికెట్లు'], ['Finance', 'वित्त', 'ఆర్థికం'], ['CRM', 'CRM', 'CRM'],
  ['WhatsApp Engage', 'WhatsApp संपर्क', 'WhatsApp ఎంగేజ్'], ['Communication', 'संचार', 'సమాచారం'], ['Insights', 'विश्लेषण', 'విశ్లేషణలు'], ['Operations', 'संचालन', 'కార్యకలాపాలు'],
  ['People', 'लोग', 'సిబ్బంది'], ['HRMS SJ', 'HRMS SJ', 'HRMS SJ'], ['Settings', 'सेटिंग्स', 'సెట్టింగ్‌లు'], ['Platform', 'प्लेटफ़ॉर्म', 'ప్లాట్‌ఫారమ్'],
  // common menu items
  ['Dashboard', 'डैशबोर्ड', 'డాష్‌బోర్డ్'], ['All Learners', 'सभी विद्यार्थी', 'అందరు విద్యార్థులు'], ['Parents', 'अभिभावक', 'తల్లిదండ్రులు'], ['Family desk', 'परिवार डेस्क', 'కుటుంబ డెస్క్'],
  ['Import learners', 'विद्यार्थी आयात करें', 'విద్యార్థులను దిగుమతి చేయండి'], ['All Batches', 'सभी बैच', 'అన్ని బ్యాచ్‌లు'], ['Active', 'चालू', 'సక్రియం'], ['Upcoming', 'आने वाले', 'రాబోయేవి'], ['Completed', 'पूरे हुए', 'పూర్తయినవి'],
  ['Messages', 'संदेश', 'సందేశాలు'], ['Assignments', 'असाइनमेंट', 'అసైన్‌మెంట్లు'], ['Family portal', 'परिवार पोर्टल', 'కుటుంబ పోర్టల్'], ['My courses', 'मेरे कोर्स', 'నా కోర్సులు'],
  ['Timetable', 'समय-सारणी', 'టైమ్‌టేబుల్'], ['My Classes', 'मेरी कक्षाएँ', 'నా తరగతులు'], ['Fees', 'फीस', 'ఫీజులు'], ['My fees', 'मेरी फीस', 'నా ఫీజులు'], ['Expenses & profit', 'खर्च और लाभ', 'ఖర్చులు & లాభం'],
  ['Leads', 'लीड', 'లీడ్‌లు'], ['Follow-ups', 'फ़ॉलो-अप', 'ఫాలో-అప్‌లు'], ['Demo classes', 'डेमो कक्षाएँ', 'డెమో తరగతులు'], ['Contacts', 'संपर्क', 'కాంటాక్ట్‌లు'], ['Campaigns', 'अभियान', 'క్యాంపెయిన్‌లు'],
  ['Reports', 'रिपोर्ट', 'నివేదికలు'], ['Branches', 'शाखाएँ', 'శాఖలు'], ['Holiday calendar', 'छुट्टियों का कैलेंडर', 'సెలవుల క్యాలెండర్'], ['Kits & stock', 'किट और स्टॉक', 'కిట్‌లు & స్టాక్'],
  ['Teachers', 'शिक्षक', 'ఉపాధ్యాయులు'], ['Teacher pay', 'शिक्षक वेतन', 'ఉపాధ్యాయుల జీతం'], ['My HR', 'मेरा HR', 'నా HR'], ['My attendance', 'मेरी उपस्थिति', 'నా హాజరు'], ['My leave', 'मेरी छुट्टी', 'నా సెలవు'],
  ['My tasks', 'मेरे काम', 'నా పనులు'], ['My payslips', 'मेरी वेतन पर्ची', 'నా పేస్లిప్‌లు'], ['Employees', 'कर्मचारी', 'ఉద్యోగులు'], ['Approvals', 'मंज़ूरियाँ', 'ఆమోదాలు'], ['Payroll', 'वेतन', 'పేరోల్'],
  ['Staff & Roles', 'स्टाफ़ और भूमिकाएँ', 'సిబ్బంది & పాత్రలు'], ['Branding', 'ब्रांडिंग', 'బ్రాండింగ్'], ['Auto reminders', 'स्वचालित रिमाइंडर', 'ఆటో రిమైండర్లు'], ['Alerts', 'अलर्ट', 'హెచ్చరికలు'],
  ['Audit Log', 'ऑडिट लॉग', 'ఆడిట్ లాగ్'], ['Plan & billing', 'प्लान और बिलिंग', 'ప్లాన్ & బిల్లింగ్'], ['System Status', 'सिस्टम स्थिति', 'సిస్టమ్ స్థితి'],
  // phase 63 pages
  ['Skill levels', 'कौशल स्तर', 'నైపుణ్య స్థాయిలు'], ['Class recordings', 'कक्षा रिकॉर्डिंग', 'తరగతి రికార్డింగ్‌లు'], ['Homework helper', 'होमवर्क सहायक', 'హోంవర్క్ సహాయకుడు'],
  ['Wallet & UPI QR', 'वॉलेट और UPI QR', 'వాలెట్ & UPI QR'], ['Discount approvals', 'छूट की मंज़ूरी', 'డిస్కౌంట్ ఆమోదాలు'], ['Cash-flow forecast', 'नकदी प्रवाह अनुमान', 'నగదు ప్రవాహ అంచనా'],
  ['E-invoices (IRN)', 'ई-इनवॉइस (IRN)', 'ఇ-ఇన్‌వాయిస్‌లు (IRN)'], ['Lead source return', 'लीड स्रोत का रिटर्न', 'లీడ్ మూలం రాబడి'], ['Counselling booking', 'काउंसलिंग बुकिंग', 'కౌన్సెలింగ్ బుకింగ్'],
  ['Duplicate learners', 'दोहरे विद्यार्थी', 'నకిలీ విద్యార్థులు'], ['Scan kits', 'किट स्कैन करें', 'కిట్‌లను స్కాన్ చేయండి'], ['Branch audits', 'शाखा ऑडिट', 'శాఖ ఆడిట్‌లు'], ['Face attendance', 'चेहरे से उपस्थिति', 'ముఖ హాజరు'],
  ['Import wizard', 'आयात सहायक', 'దిగుమతి సహాయకం'], ['Download all data', 'सारा डेटा डाउनलोड करें', 'మొత్తం డేటా డౌన్‌లోడ్'], ['My preferences', 'मेरी पसंद', 'నా ప్రాధాన్యతలు'],
  ['Status page notices', 'स्थिति पेज सूचनाएँ', 'స్థితి పేజీ నోటీసులు'], ['Family wallet & UPI QR', 'परिवार वॉलेट और UPI QR', 'కుటుంబ వాలెట్ & UPI QR'], ['E-invoices', 'ई-इनवॉइस', 'ఇ-ఇన్‌వాయిస్‌లు'],
  ['Data export', 'डेटा निर्यात', 'డేటా ఎగుమతి'], ['Status notices', 'स्थिति सूचनाएँ', 'స్థితి నోటీసులు'],
  // home cards
  ['Classes today', 'आज की कक्षाएँ', 'ఈరోజు తరగతులు'], ['Attendance today', 'आज की उपस्थिति', 'ఈరోజు హాజరు'], ['Overdue fees', 'बकाया फीस', 'బకాయి ఫీజులు'], ['New leads (7 days)', 'नई लीड (7 दिन)', 'కొత్త లీడ్‌లు (7 రోజులు)'],
  ['Classes next 7 days', 'अगले 7 दिन की कक्षाएँ', 'తదుపరి 7 రోజుల తరగతులు'], ['WhatsApp messages in today', 'आज आए WhatsApp संदेश', 'ఈరోజు వచ్చిన WhatsApp సందేశాలు'], ['Staff in today', 'आज उपस्थित स्टाफ़', 'ఈరోజు హాజరైన సిబ్బంది'],
  ['My open tasks', 'मेरे बाकी काम', 'నా పెండింగ్ పనులు'], ['Birthdays today', 'आज के जन्मदिन', 'ఈరోజు పుట్టినరోజులు'], ['Unread alerts', 'अनपढ़े अलर्ट', 'చదవని హెచ్చరికలు'],
];
const TABLE = { hi: new Map(ROWS.map((r) => [r[0], r[1]])), te: new Map(ROWS.map((r) => [r[0], r[2]])) };
/** The text in the person's staff language, or the English when there is no translation. */
export function st(s: string, lang: StaffLang = staffLang()): string { return lang === 'en' ? s : (TABLE[lang].get(s) ?? s); }
export const staffRows = () => ROWS;
