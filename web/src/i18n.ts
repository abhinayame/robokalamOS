import { useEffect, useMemo, useState } from 'react';

/**
 * Phase 48: Telugu and Hindi on the pages families see (demo booking, family page, event sign-up, admission form).
 * Staff screens stay in English. The key is the English text; a missing translation shows the English, never a blank.
 * The language comes from ?lang=, else what the family picked before (this browser), else what the school knows
 * (the parent's choice, or the language they chat in on WhatsApp), else the phone's language, else English.
 */
export type Lang = 'en' | 'te' | 'hi';
export const LANG_NAMES: [Lang, string][] = [['en', 'English'], ['te', 'తెలుగు'], ['hi', 'हिन्दी']];
const KEY = 'rk_family_lang';
const isLang = (v: unknown): v is Lang => v === 'en' || v === 'te' || v === 'hi';

// [English, Telugu, Hindi]
const ROWS: [string, string, string][] = [
  ['Loading…', 'లోడ్ అవుతోంది…', 'लोड हो रहा है…'],
  ['Language', 'భాష', 'भाषा'],
  // ---- family page
  ['This link does not work', 'ఈ లింక్ పనిచేయడం లేదు', 'यह लिंक काम नहीं कर रहा'],
  ['Hi {name} 👋', 'నమస్తే {name} 👋', 'नमस्ते {name} 👋'],
  ['💬 Message us', '💬 మాకు మెసేజ్ చేయండి', '💬 हमें मैसेज करें'],
  ['No children are linked to this page. Please message the centre.', 'ఈ పేజీకి పిల్లలెవరూ లింక్ కాలేదు. దయచేసి సెంటర్‌కి మెసేజ్ చేయండి.', 'इस पेज से कोई बच्चा नहीं जुड़ा है। कृपया सेंटर को मैसेज करें।'],
  ['📅 Coming up', '📅 రాబోయే తరగతులు', '📅 आने वाली कक्षाएँ'],
  ['No classes scheduled yet.', 'ఇంకా తరగతులు షెడ్యూల్ కాలేదు.', 'अभी कोई कक्षा तय नहीं है।'],
  ['make-up', 'మేకప్', 'मेकअप'],
  ['Join online', 'ఆన్‌లైన్‌లో చేరండి', 'ऑनलाइन जुड़ें'],
  ['Cancel', 'రద్దు చేయండి', 'रद्द करें'],
  ['Cancel this make-up class?', 'ఈ మేకప్ తరగతిని రద్దు చేయాలా?', 'यह मेकअप कक्षा रद्द करें?'],
  ['Make-up cancelled.', 'మేకప్ రద్దు అయింది.', 'मेकअप रद्द हो गई।'],
  ['✅ Attendance', '✅ హాజరు', '✅ उपस्थिति'],
  ['{a} of {b}', '{b}లో {a}', '{b} में से {a}'],
  ['classes in the last 30 days', 'గత 30 రోజుల్లో తరగతులు', 'पिछले 30 दिनों की कक्षाएँ'],
  ['Present', 'హాజరు', 'उपस्थित'], ['Late', 'ఆలస్యం', 'देर से'], ['Absent', 'గైర్హాజరు', 'अनुपस्थित'], ['On leave', 'సెలవులో', 'छुट्टी पर'],
  ['📘 What was taught', '📘 ఏం నేర్పించారు', '📘 क्या पढ़ाया गया'],
  ['missed', 'రాలేదు', 'छूट गई'],
  ['From the class', 'తరగతి నుండి', 'कक्षा से'],
  ['💰 Fees', '💰 ఫీజు', '💰 फ़ीस'],
  ['✅ Nothing due right now.', '✅ ప్రస్తుతం బాకీ ఏమీ లేదు.', '✅ अभी कुछ बकाया नहीं है।'],
  ['due', 'బాకీ', 'बकाया'], ['overdue', 'గడువు దాటింది', 'देय तिथि निकल गई'],
  ['Pay online', 'ఆన్‌లైన్‌లో చెల్లించండి', 'ऑनलाइन भुगतान करें'],
  ['Opening the payment page…', 'చెల్లింపు పేజీ తెరుస్తోంది…', 'भुगतान पेज खुल रहा है…'],
  ['✨ From the trainer', '✨ ట్రైనర్ నుండి', '✨ ट्रेनर की ओर से'],
  ['See the photo →', 'ఫోటో చూడండి →', 'फ़ोटो देखें →'],
  ['The weekly note will show here.', 'వారపు నోట్ ఇక్కడ కనిపిస్తుంది.', 'साप्ताहिक नोट यहाँ दिखेगा।'],
  ['📄 Report cards', '📄 రిపోర్ట్ కార్డులు', '📄 रिपोर्ट कार्ड'],
  ['Open PDF', 'PDF తెరవండి', 'PDF खोलें'],
  ['🌟 Showcase', '🌟 షోకేస్', '🌟 शोकेस'],
  ['Let us show {child}\'s best projects (first name only) on our', '{child} చేసిన మంచి ప్రాజెక్టులను (మొదటి పేరుతో మాత్రమే) మా', '{child} के सबसे अच्छे प्रोजेक्ट (सिर्फ़ पहले नाम के साथ) हमारे'],
  ['showcase page', 'షోకేస్ పేజీలో చూపించనివ్వండి', 'शोकेस पेज पर दिखाने दें'],
  ['. You can change this any time.', '. మీరు ఎప్పుడైనా మార్చవచ్చు.', '। आप इसे कभी भी बदल सकते हैं।'],
  ['Yes, {child}\'s projects may be shown', 'సరే, {child} ప్రాజెక్టులను చూపించవచ్చు', 'हाँ, {child} के प्रोजेक्ट दिखाए जा सकते हैं'],
  ['Thank you! Our team picks the projects to show.', 'ధన్యవాదాలు! ఏ ప్రాజెక్టులు చూపించాలో మా టీమ్ ఎంచుకుంటుంది.', 'धन्यवाद! कौन से प्रोजेक्ट दिखाने हैं, हमारी टीम चुनेगी।'],
  ['Removed from the showcase.', 'షోకేస్ నుండి తీసివేశాం.', 'शोकेस से हटा दिया गया।'],
  ['{n} project(s) on the showcase now.', 'ఇప్పుడు షోకేస్‌లో {n} ప్రాజెక్టు(లు) ఉన్నాయి.', 'अभी शोकेस पर {n} प्रोजेक्ट हैं।'],
  ['This page is just for your family. Please do not share the link.', 'ఈ పేజీ మీ కుటుంబానికి మాత్రమే. దయచేసి లింక్‌ను ఎవరితోనూ పంచుకోవద్దు.', 'यह पेज सिर्फ़ आपके परिवार के लिए है। कृपया लिंक किसी से साझा न करें।'],
  ['🔁 Make-up classes', '🔁 మేకప్ తరగతులు', '🔁 मेकअप कक्षाएँ'],
  ['No missed classes to make up in the last weeks.', 'గత వారాల్లో మేకప్ చేయాల్సిన తరగతులు లేవు.', 'पिछले हफ़्तों में मेकअप करने के लिए कोई कक्षा नहीं छूटी।'],
  ['{n} make-up(s) left this month. Pick a missed class, then a time in another batch.', 'ఈ నెల ఇంకా {n} మేకప్(లు) ఉన్నాయి. రాని తరగతిని ఎంచుకుని, వేరే బ్యాచ్‌లో సమయం ఎంచుకోండి.', 'इस महीने {n} मेकअप बाकी हैं। छूटी कक्षा चुनें, फिर दूसरे बैच में समय चुनें।'],
  ['on leave', 'సెలవులో', 'छुट्टी पर'],
  ['Choosing…', 'ఎంచుకుంటోంది…', 'चुन रहे हैं…'], ['Make it up', 'మేకప్ చేయండి', 'मेकअप करें'],
  ['Finding open seats…', 'ఖాళీ సీట్లు వెతుకుతోంది…', 'खाली सीटें ढूँढ रहे हैं…'],
  ['No open seats in the next 3 weeks. Please message the centre.', 'వచ్చే 3 వారాల్లో ఖాళీ సీట్లు లేవు. దయచేసి సెంటర్‌కి మెసేజ్ చేయండి.', 'अगले 3 हफ़्तों में कोई खाली सीट नहीं है। कृपया सेंटर को मैसेज करें।'],
  ['online', 'ఆన్‌లైన్', 'ऑनलाइन'], ['{n} seat(s)', '{n} సీటు(లు)', '{n} सीट'],
  ['Booked: {when} with {batch}.', 'బుక్ అయింది: {when}, {batch}తో.', 'बुक हो गया: {when}, {batch} के साथ।'],
  ['🗓️ Leave', '🗓️ సెలవు', '🗓️ छुट्टी'], ['From', 'నుండి', 'से'], ['To', 'వరకు', 'तक'],
  ['Reason (optional)', 'కారణం (ఐచ్ఛికం)', 'कारण (वैकल्पिक)'], ['Ask for leave', 'సెలవు అడగండి', 'छुट्टी माँगें'],
  ['Leave noted. The classes are marked as leave.', 'సెలవు నమోదైంది. ఆ తరగతులు సెలవుగా గుర్తించాం.', 'छुट्टी दर्ज हो गई। वे कक्षाएँ छुट्टी के रूप में दर्ज हैं।'],
  ['Leave request sent. You will see the answer here.', 'సెలవు అభ్యర్థన పంపాం. సమాధానం ఇక్కడ కనిపిస్తుంది.', 'छुट्टी का अनुरोध भेज दिया। जवाब यहाँ दिखेगा।'],
  ['Withdraw', 'వెనక్కి తీసుకోండి', 'वापस लें'], ['Leave withdrawn.', 'సెలవు అభ్యర్థన వెనక్కి తీసుకున్నాం.', 'छुट्टी का अनुरोध वापस ले लिया।'],
  ['⏳ Waiting', '⏳ వేచి ఉంది', '⏳ इंतज़ार में'], ['✅ Approved', '✅ ఆమోదించారు', '✅ मंज़ूर'], ['✖ Not approved', '✖ ఆమోదించలేదు', '✖ मंज़ूर नहीं'], ['↩ Withdrawn', '↩ వెనక్కి తీసుకున్నారు', '↩ वापस लिया'],
  // ---- build-at-home challenges (family page)
  ['🛠️ Build-at-home challenge', '🛠️ ఇంట్లో చేసే ఛాలెంజ్', '🛠️ घर पर बनाने का चैलेंज'],
  ['Do it by {date} · +{xp} XP', '{date} లోపు చేయండి · +{xp} XP', '{date} तक करें · +{xp} XP'],
  ['📷 Send a photo or short video', '📷 ఫోటో లేదా చిన్న వీడియో పంపండి', '📷 फ़ोटो या छोटा वीडियो भेजें'],
  ['📷 Send a new one', '📷 కొత్తది పంపండి', '📷 नया भेजें'],
  ['Uploading…', 'అప్‌లోడ్ అవుతోంది…', 'अपलोड हो रहा है…'],
  ['Sent! The trainer will look at it soon.', 'పంపాం! ట్రైనర్ త్వరలో చూస్తారు.', 'भेज दिया! ट्रेनर जल्द देखेंगे।'],
  ['⏳ With the trainer', '⏳ ట్రైనర్ దగ్గర ఉంది', '⏳ ट्रेनर के पास है'],
  ['⭐ Approved!', '⭐ ఆమోదించారు!', '⭐ मंज़ूर!'],
  ['Not yet: {note}', 'ఇంకా కాదు: {note}', 'अभी नहीं: {note}'],
  ['You can also send it to us on WhatsApp.', 'WhatsAppలో కూడా మాకు పంపవచ్చు.', 'आप इसे WhatsApp पर भी भेज सकते हैं।'],
  // ---- event sign-up
  ['Upcoming events', 'రాబోయే ఈవెంట్లు', 'आने वाले इवेंट'],
  ['No events are open right now. Please check again soon.', 'ప్రస్తుతం ఈవెంట్లు ఏవీ లేవు. త్వరలో మళ్ళీ చూడండి.', 'अभी कोई इवेंट खुला नहीं है। जल्द फिर देखें।'],
  ['Events not found', 'ఈవెంట్లు కనబడలేదు', 'इवेंट नहीं मिले'], ['Please check the link.', 'దయచేసి లింక్ సరిచూడండి.', 'कृपया लिंक जाँचें।'],
  ['Event not found', 'ఈవెంట్ కనబడలేదు', 'इवेंट नहीं मिला'],
  ['This event may have ended or the link is not right.', 'ఈ ఈవెంట్ ముగిసి ఉండవచ్చు లేదా లింక్ సరిగా లేదు.', 'यह इवेंट ख़त्म हो चुका होगा या लिंक सही नहीं है।'],
  ['Competition', 'పోటీ', 'प्रतियोगिता'], ['Event', 'ఈవెంట్', 'इवेंट'], ['Workshop', 'వర్క్‌షాప్', 'वर्कशॉप'], ['Exhibition', 'ప్రదర్శన', 'प्रदर्शनी'],
  ['{fee} per team', 'ఒక్కో టీమ్‌కు {fee}', 'प्रति टीम {fee}'], ['Free', 'ఉచితం', 'मुफ़्त'],
  ['{n} place(s) left', 'ఇంకా {n} స్థానాలు', '{n} जगह बाकी'], ['Registration closed', 'రిజిస్ట్రేషన్ ముగిసింది', 'रजिस्ट्रेशन बंद'],
  ['Teams of {n}', '{n} మంది టీమ్‌లు', '{n} की टीमें'], ['Teams of {a} to {b}', '{a} నుండి {b} మంది టీమ్‌లు', '{a} से {b} की टीमें'],
  ['Grades {a}–{b}', 'తరగతులు {a}–{b}', 'कक्षा {a}–{b}'], ['Register by {d}', '{d} లోపు రిజిస్టర్ చేయండి', '{d} तक रजिस्टर करें'],
  ['🎉 You are registered!', '🎉 మీ రిజిస్ట్రేషన్ పూర్తయింది!', '🎉 आपका रजिस्ट्रेशन हो गया!'],
  ['Team {team} is registered for {event}. We will send the reporting time and what to bring a day before.', '{team} టీమ్ {event}కి రిజిస్టర్ అయింది. రిపోర్టింగ్ సమయం, ఏం తీసుకురావాలో ఒక రోజు ముందు పంపుతాం.', 'टीम {team} {event} के लिए रजिस्टर हो गई है। पहुँचने का समय और क्या लाना है, हम एक दिन पहले भेजेंगे।'],
  ['Registration is closed', 'రిజిస్ట్రేషన్ ముగిసింది', 'रजिस्ट्रेशन बंद है'], ['All places are taken.', 'అన్ని స్థానాలు నిండిపోయాయి.', 'सभी जगहें भर गई हैं।'],
  ['This event is no longer taking registrations.', 'ఈ ఈవెంట్‌కి ఇక రిజిస్ట్రేషన్లు తీసుకోవడం లేదు.', 'यह इवेंट अब रजिस्ट्रेशन नहीं ले रहा।'],
  ['Message us on WhatsApp', 'WhatsAppలో మాకు మెసేజ్ చేయండి', 'WhatsApp पर हमें मैसेज करें'], ['if you have a question.', 'ఏవైనా సందేహాలుంటే.', 'अगर कोई सवाल हो।'],
  ['Register a team', 'టీమ్‌ను రిజిస్టర్ చేయండి', 'टीम रजिस्टर करें'], ['Team name', 'టీమ్ పేరు', 'टीम का नाम'],
  ['Children in the team', 'టీమ్‌లోని పిల్లలు', 'टीम के बच्चे'], ['Child {n} name', '{n}వ పిల్లల పేరు', 'बच्चा {n} का नाम'],
  ['Grade', 'తరగతి', 'कक्षा'], ['Grade {n}', '{n}వ తరగతి', 'कक्षा {n}'], ['KG', 'KG', 'KG'], ['＋ Add a child', '＋ మరో పిల్లవాడిని జోడించండి', '＋ एक और बच्चा जोड़ें'],
  ['Parent\'s name', 'తల్లిదండ్రుల పేరు', 'माता/पिता का नाम'], ['WhatsApp number', 'WhatsApp నంబర్', 'WhatsApp नंबर'], ['E-mail (optional)', 'ఈమెయిల్ (ఐచ్ఛికం)', 'ईमेल (वैकल्पिक)'],
  ['Please wait…', 'దయచేసి వేచి ఉండండి…', 'कृपया रुकें…'], ['Continue to pay {fee}', '{fee} చెల్లించడానికి కొనసాగండి', '{fee} भुगतान के लिए आगे बढ़ें'], ['Register', 'రిజిస్టర్ చేయండి', 'रजिस्टर करें'],
  ['Your place is held for 30 minutes while you pay. It is confirmed once Razorpay confirms the payment.', 'మీరు చెల్లించే వరకు మీ స్థానం 30 నిమిషాలు ఉంచుతాం. Razorpay చెల్లింపును నిర్ధారించిన తర్వాతే అది ఖాయమవుతుంది.', 'भुगतान के दौरान आपकी जगह 30 मिनट रखी जाती है। Razorpay के भुगतान पक्का करने पर ही वह पक्की होती है।'],
  ['Questions?', 'సందేహాలా?', 'सवाल हैं?'],
  ['Registrations are handled by {org}. Payments are processed securely by Razorpay.', 'రిజిస్ట్రేషన్లను {org} చూసుకుంటుంది. చెల్లింపులు Razorpay ద్వారా సురక్షితంగా జరుగుతాయి.', 'रजिस्ट्रेशन {org} संभालता है। भुगतान Razorpay से सुरक्षित रूप से होते हैं।'],
  // ---- demo booking
  ['📞 Call us', '📞 కాల్ చేయండి', '📞 कॉल करें'],
  ['Your child builds a real robot.', 'మీ పిల్లలు నిజమైన రోబోను తయారు చేస్తారు.', 'आपका बच्चा असली रोबोट बनाएगा।'],
  ['Motors, sensors and code: in one session at {org}, your child assembles a robot, wires it up and programs it to move. No experience needed.', 'మోటార్లు, సెన్సార్లు, కోడ్: {org}లో ఒకే సెషన్‌లో మీ పిల్లలు రోబోను అమర్చి, వైర్లు కలిపి, కదిలేలా ప్రోగ్రామ్ చేస్తారు. ముందు అనుభవం అవసరం లేదు.', 'मोटर, सेंसर और कोड: {org} में एक ही सेशन में आपका बच्चा रोबोट जोड़ेगा, तार लगाएगा और उसे चलने के लिए प्रोग्राम करेगा। पहले से अनुभव की ज़रूरत नहीं।'],
  ['Book for {price}', '{price}కి బుక్ చేయండి', '{price} में बुक करें'], ['Book a free seat', 'ఉచిత సీటు బుక్ చేయండి', 'मुफ़्त सीट बुक करें'], ['Get a call back', 'మాకు కాల్ చేయమనండి', 'कॉल बैक पाएँ'],
  ['Next session {when}', 'తదుపరి సెషన్ {when}', 'अगला सेशन {when}'], ['{n} seat(s) left', 'ఇంకా {n} సీట్లు', '{n} सीट बाकी'],
  ['How it works', 'ఎలా జరుగుతుంది', 'कैसे होता है'], ['What your child does in the session', 'సెషన్‌లో మీ పిల్లలు ఏం చేస్తారు', 'सेशन में आपका बच्चा क्या करेगा'],
  ['A real build, start to finish, guided by a trainer.', 'ట్రైనర్ మార్గదర్శకత్వంలో మొదటి నుండి చివరి వరకు నిజమైన నిర్మాణం.', 'ट्रेनर की मदद से शुरू से आख़िर तक असली निर्माण।'],
  ['Assemble', 'అమర్చడం', 'जोड़ना'], ['Put together the robot\'s chassis, wheels and motors with their own hands.', 'రోబో ఛాసిస్, చక్రాలు, మోటార్లను తమ చేతులతోనే అమర్చుతారు.', 'रोबोट का ढाँचा, पहिए और मोटर अपने हाथों से जोड़ना।'],
  ['Wire it up', 'వైర్లు కలపడం', 'तार जोड़ना'], ['Connect the board, sensors and battery, and learn what each part does.', 'బోర్డు, సెన్సార్లు, బ్యాటరీని కలిపి, ప్రతి భాగం ఏం చేస్తుందో నేర్చుకుంటారు.', 'बोर्ड, सेंसर और बैटरी जोड़ना, और हर हिस्सा क्या करता है यह सीखना।'],
  ['Code it to move', 'కదిలేలా కోడ్ చేయడం', 'चलाने के लिए कोड करना'], ['Write a first program and watch their own robot respond to it.', 'మొదటి ప్రోగ్రామ్ రాసి, తమ రోబో దానికి స్పందించడం చూస్తారు.', 'पहला प्रोग्राम लिखना और अपने रोबोट को उस पर चलते देखना।'],
  ['Waitlist', 'వెయిట్‌లిస్ట్', 'वेटलिस्ट'], ['Talk to us', 'మాతో మాట్లాడండి', 'हमसे बात करें'], ['Book a seat', 'సీటు బుక్ చేయండి', 'सीट बुक करें'],
  ['Get the next free seat', 'తదుపరి ఖాళీ సీటు పొందండి', 'अगली खाली सीट पाएँ'], ['Pick a time that suits you', 'మీకు అనుకూలమైన సమయం ఎంచుకోండి', 'अपनी सुविधा का समय चुनें'],
  ['Pick a time', 'సమయం ఎంచుకోండి', 'समय चुनें'], ['Your details', 'మీ వివరాలు', 'आपकी जानकारी'], ['Confirm', 'నిర్ధారించండి', 'पक्का करें'],
  ['Child\'s name', 'పిల్లల పేరు', 'बच्चे का नाम'], ['Parent\'s WhatsApp number', 'తల్లిదండ్రుల WhatsApp నంబర్', 'माता/पिता का WhatsApp नंबर'],
  ['10 digit mobile', '10 అంకెల మొబైల్', '10 अंकों का मोबाइल'], ['E-mail', 'ఈమెయిల్', 'ईमेल'], ['(optional, for the confirmation and receipt)', '(ఐచ్ఛికం, నిర్ధారణ మరియు రసీదు కోసం)', '(वैकल्पिक, पुष्टि और रसीद के लिए)'],
  ['Choose a time', 'సమయం ఎంచుకోండి', 'समय चुनें'], ['Tap a session to continue.', 'కొనసాగడానికి ఒక సెషన్‌ను నొక్కండి.', 'आगे बढ़ने के लिए एक सेशन चुनें।'],
  ['Have a promo code?', 'ప్రోమో కోడ్ ఉందా?', 'प्रोमो कोड है?'], ['Apply', 'వర్తింపజేయండి', 'लागू करें'], ['Promo code', 'ప్రోమో కోడ్', 'प्रोमो कोड'],
  ['Holding your seat…', 'మీ సీటు ఉంచుతోంది…', 'आपकी सीट रोकी जा रही है…'], ['Booking…', 'బుక్ అవుతోంది…', 'बुक हो रहा है…'],
  ['Pay {price} & confirm seat', '{price} చెల్లించి సీటు ఖాయం చేయండి', '{price} देकर सीट पक्की करें'], ['Confirm my seat', 'నా సీటు ఖాయం చేయండి', 'मेरी सीट पक्की करें'],
  ['Not sure yet? Get a call back', 'ఇంకా నిర్ణయించలేదా? మాకు కాల్ చేయమనండి', 'अभी तय नहीं? कॉल बैक पाएँ'],
  ['Join the waitlist', 'వెయిట్‌లిస్ట్‌లో చేరండి', 'वेटलिस्ट में जुड़ें'], ['Adding you…', 'మిమ్మల్ని చేర్చుతోంది…', 'आपको जोड़ रहे हैं…'], ['Back to the open sessions', 'ఖాళీ సెషన్లకు తిరిగి', 'खुले सेशन पर वापस'],
  ['Anything we should know?', 'మేము తెలుసుకోవాల్సినది ఏదైనా?', 'कुछ और जो हमें जानना चाहिए?'], ['(optional)', '(ఐచ్ఛికం)', '(वैकल्पिक)'],
  ['Sending…', 'పంపుతోంది…', 'भेज रहे हैं…'], ['Request call back', 'కాల్ బ్యాక్ అడగండి', 'कॉल बैक माँगें'], ['Chat on WhatsApp', 'WhatsAppలో చాట్ చేయండి', 'WhatsApp पर चैट करें'],
  ['Your seat is booked! 🎉', 'మీ సీటు బుక్ అయింది! 🎉', 'आपकी सीट बुक हो गई! 🎉'], ['Thank you! 🙌', 'ధన్యవాదాలు! 🙌', 'धन्यवाद! 🙌'],
  ['You\'re #{n} on the waitlist', 'వెయిట్‌లిస్ట్‌లో మీరు #{n}', 'वेटलिस्ट में आप #{n} पर हैं'],
  ['Class', 'తరగతి', 'कक्षा'], ['When', 'ఎప్పుడు', 'कब'], ['View my booking', 'నా బుకింగ్ చూడండి', 'मेरी बुकिंग देखें'],
  ['We have sent the details to your WhatsApp. See you there!', 'వివరాలు మీ WhatsAppకి పంపాం. అక్కడ కలుద్దాం!', 'जानकारी आपके WhatsApp पर भेज दी है। वहीं मिलते हैं!'],
  ['Questions', 'ప్రశ్నలు', 'सवाल'], ['Good to know', 'తెలుసుకోవాల్సినవి', 'जानने योग्य'],
  ['Does my child need any experience?', 'నా పిల్లలకు ముందు అనుభవం అవసరమా?', 'क्या मेरे बच्चे को पहले से अनुभव चाहिए?'],
  ['No. The session starts from the basics, and the trainer guides every step.', 'అవసరం లేదు. సెషన్ ప్రాథమిక విషయాల నుండి మొదలవుతుంది, ప్రతి అడుగులో ట్రైనర్ సహాయం చేస్తారు.', 'नहीं। सेशन बुनियादी बातों से शुरू होता है और ट्रेनर हर कदम पर मदद करते हैं।'],
  ['Ready to build?', 'తయారు చేయడానికి సిద్ధమా?', 'बनाने के लिए तैयार?'], ['Reserve a seat', 'సీటు రిజర్వ్ చేయండి', 'सीट रिज़र्व करें'],
  ['Leave your details and we will call you.', 'మీ వివరాలు ఇవ్వండి, మేము కాల్ చేస్తాం.', 'अपनी जानकारी दें, हम कॉल करेंगे।'],
  ['Continue to details', 'వివరాలకు కొనసాగండి', 'जानकारी भरने के लिए आगे बढ़ें'],
  ['Loading the available sessions…', 'అందుబాటులో ఉన్న సెషన్లు లోడ్ అవుతున్నాయి…', 'उपलब्ध सेशन लोड हो रहे हैं…'],
  ['Online booking is not available right now. Please contact us directly.', 'ప్రస్తుతం ఆన్‌లైన్ బుకింగ్ అందుబాటులో లేదు. దయచేసి నేరుగా సంప్రదించండి.', 'अभी ऑनलाइन बुकिंग उपलब्ध नहीं है। कृपया सीधे संपर्क करें।'],
  ['I am the parent or guardian, and I agree that {org} may contact me about this class by phone, WhatsApp or e-mail. These details are used only for that.', 'నేను తల్లి/తండ్రి లేదా సంరక్షకుడిని. ఈ తరగతి గురించి {org} నన్ను ఫోన్, WhatsApp లేదా ఈమెయిల్ ద్వారా సంప్రదించడానికి అంగీకరిస్తున్నాను. ఈ వివరాలు దానికోసం మాత్రమే వాడతారు.', 'मैं माता/पिता या अभिभावक हूँ, और मैं सहमत हूँ कि {org} इस कक्षा के बारे में मुझसे फ़ोन, WhatsApp या ईमेल से संपर्क कर सकता है। यह जानकारी सिर्फ़ इसी के लिए इस्तेमाल होती है।'],
  ['A counsellor will call you soon.', 'కౌన్సెలర్ త్వరలో మీకు కాల్ చేస్తారు.', 'काउंसलर जल्द ही आपको कॉल करेंगे।'],
  ['Chat on WhatsApp now', 'ఇప్పుడే WhatsAppలో చాట్ చేయండి', 'अभी WhatsApp पर चैट करें'],
  ['If a seat opens up, we will hold it for you and send you a link to book.', 'సీటు ఖాళీ అయితే, మీకోసం ఉంచి బుక్ చేసుకోవడానికి లింక్ పంపుతాం.', 'सीट खाली होने पर हम उसे आपके लिए रोकेंगे और बुक करने का लिंक भेजेंगे।'],
  ['Leave your details and a counsellor will call you to find a good time.', 'మీ వివరాలు ఇవ్వండి, అనుకూలమైన సమయం కోసం కౌన్సెలర్ కాల్ చేస్తారు.', 'अपनी जानकारी दें, सही समय तय करने के लिए काउंसलर कॉल करेंगे।'],
  ['No payment now. If a seat opens up, we hold it for you and send you a link.', 'ఇప్పుడు చెల్లింపు లేదు. సీటు ఖాళీ అయితే మీకోసం ఉంచి లింక్ పంపుతాం.', 'अभी कोई भुगतान नहीं। सीट खाली होने पर हम उसे आपके लिए रोककर लिंक भेजेंगे।'],
  ['Pay & confirm', 'చెల్లించి ఖాయం చేయండి', 'भुगतान करके पक्का करें'],
  ['Takes less than a minute.', 'ఒక నిమిషం కంటే తక్కువ సమయం పడుతుంది.', 'एक मिनट से भी कम समय लगता है।'],
  ['There are no open sessions right now. Leave your details and we will call you when the next one opens.', 'ప్రస్తుతం ఖాళీ సెషన్లు లేవు. మీ వివరాలు ఇవ్వండి, తదుపరి సెషన్ తెరవగానే కాల్ చేస్తాం.', 'अभी कोई खुला सेशन नहीं है। अपनी जानकारी दें, अगला सेशन खुलते ही हम कॉल करेंगे।'],
  ['We have your details.', 'మీ వివరాలు మాకు అందాయి.', 'आपकी जानकारी हमें मिल गई है।'],
  ['We will remind you before the class.', 'తరగతికి ముందు గుర్తు చేస్తాం.', 'कक्षा से पहले हम आपको याद दिलाएँगे।'],
  ['🔒 Secure payment with Razorpay: UPI, card or net banking. Your seat is held for a few minutes while you pay. If you join a course, this amount is adjusted against the course fee.', '🔒 Razorpay ద్వారా సురక్షిత చెల్లింపు: UPI, కార్డ్ లేదా నెట్ బ్యాంకింగ్. మీరు చెల్లించే వరకు కొన్ని నిమిషాలు సీటు ఉంచుతాం. మీరు కోర్సులో చేరితే, ఈ మొత్తం కోర్సు ఫీజులో సర్దుబాటు అవుతుంది.', '🔒 Razorpay से सुरक्षित भुगतान: UPI, कार्ड या नेट बैंकिंग। भुगतान के दौरान आपकी सीट कुछ मिनट रोकी जाती है। कोर्स में जुड़ने पर यह राशि कोर्स फ़ीस में समायोजित हो जाती है।'],
  // ---- admission form
  ['Admission form', 'అడ్మిషన్ ఫారం', 'एडमिशन फ़ॉर्म'],
  ['Fill this in for your child. It takes about 3 minutes.', 'మీ పిల్లల కోసం దీన్ని నింపండి. సుమారు 3 నిమిషాలు పడుతుంది.', 'अपने बच्चे के लिए इसे भरें। लगभग 3 मिनट लगेंगे।'],
  ['Child', 'పిల్లలు', 'बच्चा'], ['Child\'s full name', 'పిల్లల పూర్తి పేరు', 'बच्चे का पूरा नाम'], ['Date of birth', 'పుట్టిన తేదీ', 'जन्म तिथि'],
  ['Class / grade', 'తరగతి', 'कक्षा'], ['Choose', 'ఎంచుకోండి', 'चुनें'], ['School', 'పాఠశాల', 'स्कूल'],
  ['Parent / guardian', 'తల్లిదండ్రులు / సంరక్షకులు', 'माता-पिता / अभिभावक'], ['Parent / guardian name', 'తల్లిదండ్రులు / సంరక్షకుల పేరు', 'माता-पिता / अभिभावक का नाम'],
  ['Mobile (WhatsApp)', 'మొబైల్ (WhatsApp)', 'मोबाइल (WhatsApp)'], ['Address', 'చిరునామా', 'पता'], ['Course', 'కోర్సు', 'कोर्स'], ['Not sure yet', 'ఇంకా నిర్ణయించలేదు', 'अभी तय नहीं'],
  ['Terms and conditions (version {v})', 'నిబంధనలు మరియు షరతులు (వెర్షన్ {v})', 'नियम और शर्तें (संस्करण {v})'],
  ['Please read these before you accept.', 'అంగీకరించే ముందు దయచేసి చదవండి.', 'स्वीकार करने से पहले कृपया इन्हें पढ़ें।'],
  ['Photos of your child', 'మీ పిల్లల ఫోటోలు', 'आपके बच्चे की फ़ोटो'],
  ['Yes, the centre may share class and project photos that show my child.', 'అవును, నా పిల్లవాడు కనిపించే తరగతి మరియు ప్రాజెక్ట్ ఫోటోలను సెంటర్ పంచుకోవచ్చు.', 'हाँ, केंद्र मेरे बच्चे वाली कक्षा और प्रोजेक्ट की फ़ोटो साझा कर सकता है।'],
  ['No photos of my child, please.', 'దయచేసి నా పిల్లల ఫోటోలు వద్దు.', 'कृपया मेरे बच्चे की फ़ोटो नहीं।'],
  ['I have read the terms above and I accept them.', 'పై నిబంధనలను చదివాను, వాటిని అంగీకరిస్తున్నాను.', 'मैंने ऊपर की शर्तें पढ़ ली हैं और मैं इन्हें स्वीकार करता/करती हूँ।'],
  ['Type your full name to sign', 'సంతకంగా మీ పూర్తి పేరు టైప్ చేయండి', 'हस्ताक्षर के लिए अपना पूरा नाम लिखें'],
  ['It must match the parent / guardian name above.', 'పైన ఉన్న తల్లిదండ్రులు / సంరక్షకుల పేరుతో సరిపోలాలి.', 'यह ऊपर लिखे माता-पिता / अभिभावक के नाम से मेल खाना चाहिए।'],
  ['We keep the time you submit, this exact version of the terms, and a copy for you.', 'మీరు సమర్పించిన సమయం, ఈ నిబంధనల వెర్షన్, మీకోసం ఒక కాపీ మేము భద్రపరుస్తాం.', 'हम आपके जमा करने का समय, शर्तों का यही संस्करण और आपके लिए एक कॉपी रखते हैं।'],
  ['Submit the form', 'ఫారం సమర్పించండి', 'फ़ॉर्म जमा करें'], ['Submitting…', 'సమర్పిస్తోంది…', 'जमा हो रहा है…'],
  ['Form received! 🎉', 'ఫారం అందింది! 🎉', 'फ़ॉर्म मिल गया! 🎉'],
  ['Your form number is {no}. Our team will call you about the next steps.', 'మీ ఫారం నంబర్ {no}. తదుపరి దశల గురించి మా టీమ్ మీకు కాల్ చేస్తుంది.', 'आपका फ़ॉर्म नंबर {no} है। आगे के बारे में हमारी टीम आपको कॉल करेगी।'],
  ['A copy has been sent to your WhatsApp.', 'కాపీ మీ WhatsAppకి పంపాం.', 'एक कॉपी आपके WhatsApp पर भेज दी है।'], ['A copy has been sent to your e-mail.', 'కాపీ మీ ఈమెయిల్‌కి పంపాం.', 'एक कॉपी आपके ईमेल पर भेज दी है।'],
  ['Please download and keep your copy.', 'దయచేసి మీ కాపీని డౌన్‌లోడ్ చేసి ఉంచుకోండి.', 'कृपया अपनी कॉपी डाउनलोड करके रखें।'],
  ['Download your copy (PDF)', 'మీ కాపీ డౌన్‌లోడ్ చేయండి (PDF)', 'अपनी कॉपी डाउनलोड करें (PDF)'],
  ['Admissions are not open online right now.', 'ప్రస్తుతం ఆన్‌లైన్ అడ్మిషన్లు అందుబాటులో లేవు.', 'अभी ऑनलाइन एडमिशन खुले नहीं हैं।'],
  ['Please contact the centre.', 'దయచేసి సెంటర్‌ను సంప్రదించండి.', 'कृपया सेंटर से संपर्क करें।'],
  // Phase 64: EMI line and parent–teacher meetings
  ['💳 EMI from {amt}/month', '💳 నెలకు {amt} నుంచి EMI', '💳 {amt}/माह से EMI'],
  ['months', 'నెలలు', 'महीने'],
  ['no-cost', 'అదనపు ఖర్చు లేకుండా', 'बिना अतिरिक्त खर्च'],
  ['🤝 Parent–teacher meeting', '🤝 తల్లిదండ్రులు–టీచర్ సమావేశం', '🤝 अभिभावक–शिक्षक मीटिंग'],
  ['Cancel this meeting?', 'ఈ సమావేశాన్ని రద్దు చేయాలా?', 'क्या यह मीटिंग रद्द करें?'],
  ['Meeting cancelled.', 'సమావేశం రద్దు చేయబడింది.', 'मीटिंग रद्द कर दी गई।'],
  ['Pick a time to meet {child}\'s trainer.', '{child} ట్రైనర్‌ను కలవడానికి ఒక సమయం ఎంచుకోండి.', '{child} के ट्रेनर से मिलने का समय चुनें।'],
  ['Anything you want to discuss? (optional)', 'ఏదైనా చర్చించాలనుకుంటున్నారా? (ఐచ్ఛికం)', 'कुछ बात करनी है? (वैकल्पिक)'],
  ['Meeting booked. We will remind you the day before.', 'సమావేశం బుక్ అయింది. ముందు రోజు మీకు గుర్తు చేస్తాము.', 'मीटिंग बुक हो गई। हम एक दिन पहले याद दिलाएँगे।'],
];

const TABLE: Record<'te' | 'hi', Map<string, string>> = { te: new Map(ROWS.map((r) => [r[0], r[1]])), hi: new Map(ROWS.map((r) => [r[0], r[2]])) };
const fill = (s: string, v?: Record<string, string | number>) => (v ? s.replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m)) : s);
export const translate = (lang: Lang, s: string, v?: Record<string, string | number>) => fill(lang === 'en' ? s : (TABLE[lang].get(s) ?? s), v);
export type T = (s: string, v?: Record<string, string | number>) => string;
/** For tests: the rows of the table. */
export const rows = () => ROWS;

function initial(fallback?: Lang | null): Lang {
  try { const u = new URLSearchParams(window.location.search).get('lang'); if (isLang(u)) return u; } catch { /* no URL */ }
  try { const s = localStorage.getItem(KEY); if (isLang(s)) return s; } catch { /* storage blocked */ }
  if (fallback && isLang(fallback)) return fallback;
  const nav = (typeof navigator !== 'undefined' ? navigator.language : '').slice(0, 2);
  return isLang(nav) ? nav : 'en';
}

/** The family's language for this page, how to change it (remembered in this browser), and the translator. */
export function useFamilyLang(serverLang?: Lang | null): { lang: Lang; setLang: (l: Lang) => void; t: T } {
  const [lang, set] = useState<Lang>(() => initial(serverLang));
  const [touched, setTouched] = useState(false);
  // the school's answer arrives after the first render: use it unless the family already picked here or in the link
  useEffect(() => { if (!touched && serverLang && isLang(serverLang)) set(initial(serverLang)); }, [serverLang]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const setLang = (l: Lang) => { setTouched(true); set(l); try { localStorage.setItem(KEY, l); } catch { /* storage blocked */ } };
  const t = useMemo<T>(() => (s, v) => translate(lang, s, v), [lang]);
  return { lang, setLang, t };
}
