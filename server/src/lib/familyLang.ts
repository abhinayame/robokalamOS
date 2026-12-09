import { queryOne, type Db } from '../db/pool.js';

/**
 * Phase 48: the words families read, in English, Telugu and Hindi. Staff screens stay in English.
 * Keys are the English text (with {placeholders}); a missing translation falls back to English, never to a blank.
 */
export type Lang = 'en' | 'te' | 'hi';
export const LANGS: readonly Lang[] = ['en', 'te', 'hi'];
export const asLang = (v: unknown): Lang => (v === 'te' || v === 'hi' ? v : 'en');

const T: Record<'te' | 'hi', Record<string, string>> = {
  te: {
    // birthdays
    'Happy birthday, {child}! 🎂': 'పుట్టినరోజు శుభాకాంక్షలు, {child}! 🎂',
    'Wishing you a wonderful year full of fun, curiosity and amazing builds.': 'సరదా, కుతూహలం, అద్భుతమైన ప్రాజెక్టులతో నిండిన గొప్ప సంవత్సరం కావాలని కోరుకుంటున్నాను.',
    'You have earned the {badge} badge today.': 'ఈ రోజు నీకు {badge} బ్యాడ్జ్ వచ్చింది.',
    'Here are {xp} birthday XP for you.': 'నీకు {xp} పుట్టినరోజు XP బహుమతి.',
    '— {trainer}, your trainer at {org}': '— {trainer}, {org}లో నీ ట్రైనర్',
    // challenges
    '🛠️ Build-at-home challenge for {child}: {title}': '🛠️ {child} కోసం ఇంట్లో చేసే ఛాలెంజ్: {title}',
    'Do it by {due}. Send a photo or a short video of it here on WhatsApp, or on your family page: {url}': '{due} లోపు పూర్తి చేయండి. దాని ఫోటో లేదా చిన్న వీడియోను ఇక్కడ WhatsAppలో గానీ, మీ ఫ్యామిలీ పేజీలో గానీ పంపండి: {url}',
    '{trainer} will check it and {child} earns {xp} XP.': '{trainer} చూసి ఆమోదిస్తే {child}కి {xp} XP వస్తాయి.',
    'Build-at-home challenge: {title}': 'ఇంట్లో చేసే ఛాలెంజ్: {title}',
    'Open the family page': 'ఫ్యామిలీ పేజీ తెరవండి',
    'Got it! 🎉 {trainer} will look at {child}\'s "{title}" soon.': 'అందింది! 🎉 {trainer} త్వరలో {child} చేసిన "{title}" చూస్తారు.',
    '⭐ {trainer} approved {child}\'s "{title}"! +{xp} XP.': '⭐ {trainer} {child} చేసిన "{title}"ను ఆమోదించారు! +{xp} XP.',
    '{trainer} looked at {child}\'s "{title}": {note} Send a new photo or video when it is ready.': '{trainer} {child} చేసిన "{title}" చూశారు: {note} సిద్ధమైనప్పుడు కొత్త ఫోటో లేదా వీడియో పంపండి.',
    // admission form
    'Thank you! We received the admission form for {child} (form {no}).': 'ధన్యవాదాలు! {child} అడ్మిషన్ ఫారం (ఫారం {no}) మాకు అందింది.',
    'Your copy, with the terms you accepted: {url}': 'మీరు అంగీకరించిన నిబంధనలతో మీ కాపీ: {url}',
    'Admission form {no}': 'అడ్మిషన్ ఫారం {no}',
    'Download your copy (PDF)': 'మీ కాపీ డౌన్‌లోడ్ చేయండి (PDF)',
    'Admission form': 'అడ్మిషన్ ఫారం',
    'Child': 'పిల్లవాడు/పిల్ల', 'Date of birth': 'పుట్టిన తేదీ', 'Class / grade': 'తరగతి', 'School': 'పాఠశాల', 'Parent / guardian': 'తల్లిదండ్రులు / సంరక్షకులు',
    'Mobile': 'మొబైల్', 'E-mail': 'ఈమెయిల్', 'Address': 'చిరునామా', 'Course': 'కోర్సు', 'Notes': 'గమనికలు',
    'Terms accepted (version {v})': 'అంగీకరించిన నిబంధనలు (వెర్షన్ {v})',
    'Signed by typing the name': 'పేరు టైప్ చేసి సంతకం చేసినవారు', 'Accepted at': 'అంగీకరించిన సమయం', 'From': 'ఎక్కడి నుండి',
    'Fingerprint of the terms (SHA-256)': 'నిబంధనల గుర్తింపు (SHA-256)',
    'This copy was made by the school\'s system when the form was submitted. The terms above are the exact words that were shown and accepted.': 'ఫారం సమర్పించినప్పుడు పాఠశాల సిస్టమ్ ఈ కాపీని తయారు చేసింది. పైన ఉన్న నిబంధనలు చూపించి, అంగీకరించిన పదాలు యథాతథంగా ఉన్నాయి.',
    // report card
    'Monthly progress report': 'నెలవారీ ప్రగతి నివేదిక', 'Attendance': 'హాజరు', 'Average score': 'సగటు మార్కులు', 'Assignments done': 'పూర్తి చేసిన అసైన్‌మెంట్లు',
    'XP earned': 'సంపాదించిన XP', 'Scores': 'మార్కులు', 'Badges earned': 'సంపాదించిన బ్యాడ్జ్‌లు', 'Teacher notes': 'టీచర్ గమనికలు',
    'No classes were marked this month.': 'ఈ నెల తరగతుల హాజరు నమోదు కాలేదు.', 'No scores were recorded this month.': 'ఈ నెల మార్కులు నమోదు కాలేదు.',
    'Compared with last month: {n} points.': 'గత నెలతో పోలిస్తే: {n} పాయింట్లు.', 'No badges this month.': 'ఈ నెల బ్యాడ్జ్‌లు లేవు.',
    'No notes from teachers this month.': 'ఈ నెల టీచర్ గమనికలు లేవు.', 'present': 'హాజరు', 'late': 'ఆలస్యం', 'absent': 'గైర్హాజరు', 'excused': 'సెలవు',
    'Generated from the attendance, score and activity records of the learning platform.': 'లెర్నింగ్ ప్లాట్‌ఫామ్‌లోని హాజరు, మార్కులు, కార్యకలాపాల రికార్డుల నుండి తయారైంది.',
    // receipts
    'FEE RECEIPT': 'ఫీజు రసీదు', 'RECEIPT': 'రసీదు', 'Receipt no': 'రసీదు నం.', 'Receipt': 'రసీదు', 'Date': 'తేదీ', 'Received from': 'ఎవరి నుండి',
    'Paid by': 'చెల్లింపు విధానం', 'PAID TOWARDS': 'దేనికి చెల్లించారు', 'AMOUNT': 'మొత్తం', 'Advance / credit': 'అడ్వాన్స్ / క్రెడిట్', 'Advance': 'అడ్వాన్స్',
    'Amount received': 'అందిన మొత్తం', 'AMOUNT RECEIVED': 'అందిన మొత్తం', 'Fee': 'ఫీజు', 'Discount given': 'ఇచ్చిన తగ్గింపు', 'Discount': 'తగ్గింపు',
    'Fee after discount': 'తగ్గింపు తర్వాత ఫీజు', 'Paid so far (with this receipt)': 'ఇప్పటివరకు చెల్లించినది (ఈ రసీదుతో)', 'Paid so far': 'ఇప్పటివరకు చెల్లించినది',
    'Balance due': 'చెల్లించాల్సిన బాకీ', 'Balance': 'బాకీ', 'Level': 'లెవెల్', 'Refunded': 'తిరిగి ఇచ్చినది', 'Cancelled': 'రద్దు చేయబడింది',
    'Authorised signatory': 'అధికార సంతకం', 'This is a computer generated receipt.': 'ఇది కంప్యూటర్ ద్వారా తయారైన రసీదు.', 'PAID': 'చెల్లించారు', 'CANCELLED': 'రద్దు',
    'Learner ID': 'విద్యార్థి ID', 'Reference': 'రిఫరెన్స్', 'Name': 'పేరు', 'TOTAL': 'మొత్తం', 'Computer generated receipt · thank you': 'కంప్యూటర్ రసీదు · ధన్యవాదాలు',
    'CORRECTED (revision {n})': 'సవరించబడింది (రివిజన్ {n})',
  },
  hi: {
    'Happy birthday, {child}! 🎂': 'जन्मदिन की बहुत-बहुत शुभकामनाएँ, {child}! 🎂',
    'Wishing you a wonderful year full of fun, curiosity and amazing builds.': 'तुम्हारा यह साल मस्ती, जिज्ञासा और शानदार प्रोजेक्ट्स से भरा हो।',
    'You have earned the {badge} badge today.': 'आज तुम्हें {badge} बैज मिला है।',
    'Here are {xp} birthday XP for you.': 'तुम्हारे लिए {xp} जन्मदिन XP का तोहफ़ा।',
    '— {trainer}, your trainer at {org}': '— {trainer}, {org} में तुम्हारे ट्रेनर',
    '🛠️ Build-at-home challenge for {child}: {title}': '🛠️ {child} के लिए घर पर बनाने का चैलेंज: {title}',
    'Do it by {due}. Send a photo or a short video of it here on WhatsApp, or on your family page: {url}': '{due} तक पूरा करें। इसकी फ़ोटो या छोटा वीडियो यहीं WhatsApp पर भेजें, या अपने फ़ैमिली पेज पर: {url}',
    '{trainer} will check it and {child} earns {xp} XP.': '{trainer} देखकर मंज़ूर करेंगे और {child} को {xp} XP मिलेंगे।',
    'Build-at-home challenge: {title}': 'घर पर बनाने का चैलेंज: {title}',
    'Open the family page': 'फ़ैमिली पेज खोलें',
    'Got it! 🎉 {trainer} will look at {child}\'s "{title}" soon.': 'मिल गया! 🎉 {trainer} जल्द ही {child} का "{title}" देखेंगे।',
    '⭐ {trainer} approved {child}\'s "{title}"! +{xp} XP.': '⭐ {trainer} ने {child} का "{title}" मंज़ूर कर दिया! +{xp} XP.',
    '{trainer} looked at {child}\'s "{title}": {note} Send a new photo or video when it is ready.': '{trainer} ने {child} का "{title}" देखा: {note} तैयार होने पर नई फ़ोटो या वीडियो भेजें।',
    'Thank you! We received the admission form for {child} (form {no}).': 'धन्यवाद! हमें {child} का एडमिशन फ़ॉर्म (फ़ॉर्म {no}) मिल गया है।',
    'Your copy, with the terms you accepted: {url}': 'आपकी स्वीकार की गई शर्तों के साथ आपकी कॉपी: {url}',
    'Admission form {no}': 'एडमिशन फ़ॉर्म {no}',
    'Download your copy (PDF)': 'अपनी कॉपी डाउनलोड करें (PDF)',
    'Admission form': 'एडमिशन फ़ॉर्म',
    'Child': 'बच्चा/बच्ची', 'Date of birth': 'जन्म तिथि', 'Class / grade': 'कक्षा', 'School': 'स्कूल', 'Parent / guardian': 'माता-पिता / अभिभावक',
    'Mobile': 'मोबाइल', 'E-mail': 'ईमेल', 'Address': 'पता', 'Course': 'कोर्स', 'Notes': 'टिप्पणी',
    'Terms accepted (version {v})': 'स्वीकार की गई शर्तें (संस्करण {v})',
    'Signed by typing the name': 'नाम लिखकर हस्ताक्षर करने वाले', 'Accepted at': 'स्वीकार करने का समय', 'From': 'कहाँ से',
    'Fingerprint of the terms (SHA-256)': 'शर्तों की पहचान (SHA-256)',
    'This copy was made by the school\'s system when the form was submitted. The terms above are the exact words that were shown and accepted.': 'फ़ॉर्म जमा होते समय स्कूल के सिस्टम ने यह कॉपी बनाई। ऊपर की शर्तें वही शब्द हैं जो दिखाए और स्वीकार किए गए थे।',
    'Monthly progress report': 'मासिक प्रगति रिपोर्ट', 'Attendance': 'उपस्थिति', 'Average score': 'औसत अंक', 'Assignments done': 'पूरे किए असाइनमेंट',
    'XP earned': 'कमाए XP', 'Scores': 'अंक', 'Badges earned': 'मिले बैज', 'Teacher notes': 'शिक्षक की टिप्पणियाँ',
    'No classes were marked this month.': 'इस महीने कक्षाओं की उपस्थिति दर्ज नहीं हुई।', 'No scores were recorded this month.': 'इस महीने अंक दर्ज नहीं हुए।',
    'Compared with last month: {n} points.': 'पिछले महीने की तुलना में: {n} अंक।', 'No badges this month.': 'इस महीने कोई बैज नहीं।',
    'No notes from teachers this month.': 'इस महीने शिक्षकों की कोई टिप्पणी नहीं।', 'present': 'उपस्थित', 'late': 'देर से', 'absent': 'अनुपस्थित', 'excused': 'छुट्टी',
    'Generated from the attendance, score and activity records of the learning platform.': 'लर्निंग प्लेटफ़ॉर्म के उपस्थिति, अंक और गतिविधि रिकॉर्ड से बनाई गई।',
    'FEE RECEIPT': 'फ़ीस रसीद', 'RECEIPT': 'रसीद', 'Receipt no': 'रसीद नं.', 'Receipt': 'रसीद', 'Date': 'तारीख़', 'Received from': 'किससे प्राप्त',
    'Paid by': 'भुगतान का तरीका', 'PAID TOWARDS': 'किसके लिए भुगतान', 'AMOUNT': 'राशि', 'Advance / credit': 'एडवांस / क्रेडिट', 'Advance': 'एडवांस',
    'Amount received': 'प्राप्त राशि', 'AMOUNT RECEIVED': 'प्राप्त राशि', 'Fee': 'फ़ीस', 'Discount given': 'दी गई छूट', 'Discount': 'छूट',
    'Fee after discount': 'छूट के बाद फ़ीस', 'Paid so far (with this receipt)': 'अब तक भुगतान (इस रसीद सहित)', 'Paid so far': 'अब तक भुगतान',
    'Balance due': 'बकाया राशि', 'Balance': 'बकाया', 'Level': 'लेवल', 'Refunded': 'वापस किया', 'Cancelled': 'रद्द',
    'Authorised signatory': 'अधिकृत हस्ताक्षर', 'This is a computer generated receipt.': 'यह कंप्यूटर से बनी रसीद है।', 'PAID': 'भुगतान हुआ', 'CANCELLED': 'रद्द',
    'Learner ID': 'विद्यार्थी ID', 'Reference': 'रेफ़रेंस', 'Name': 'नाम', 'TOTAL': 'कुल', 'Computer generated receipt · thank you': 'कंप्यूटर रसीद · धन्यवाद',
    'CORRECTED (revision {n})': 'संशोधित (संशोधन {n})',
  },
};

const fill = (s: string, v?: Record<string, string | number>) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m)) : s);
export function tr(lang: Lang, s: string, vars?: Record<string, string | number>) {
  return fill(lang === 'en' ? s : (T[lang][s] ?? s), vars);
}
export const translator = (lang: Lang) => (s: string, vars?: Record<string, string | number>) => tr(lang, s, vars);
/** For tests: every key has a translation in both languages. */
export const keysOf = (lang: 'te' | 'hi') => Object.keys(T[lang]);

/**
 * The language of a family: what the parent chose on their page, else the language they chat in on WhatsApp, else English.
 * Looked up by parent, or by a child (their primary parent).
 */
export async function familyLang(a: { parentId?: string | null; learnerId?: string | null; orgId: string }, db?: Db): Promise<Lang> {
  const p = a.parentId
    ? await queryOne(`SELECT pa.lang, pa.mobile FROM parents pa WHERE pa.id = $1 AND pa.org_id = $2`, [a.parentId, a.orgId], db)
    : a.learnerId ? await queryOne(`SELECT pa.lang, COALESCE(pa.mobile, l.mobile) AS mobile FROM learners l LEFT JOIN learner_parents lp ON lp.learner_id = l.id AND lp.is_primary = TRUE
        LEFT JOIN parents pa ON pa.id = lp.parent_id AND pa.deleted_at IS NULL WHERE l.id = $1 AND l.org_id = $2`, [a.learnerId, a.orgId], db) : null;
  if (p?.lang) return asLang(p.lang);
  if (p?.mobile) { const c = await queryOne(`SELECT lang FROM wa_contacts WHERE org_id = $1 AND phone = $2`, [a.orgId, p.mobile], db); if (c?.lang) return asLang(c.lang); }
  return 'en';
}
