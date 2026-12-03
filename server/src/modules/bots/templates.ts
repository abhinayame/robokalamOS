import type { Definition } from './engine.js';

/**
 * Ready-made bots to start from. Text in [square brackets] is for the school to fill in before switching a bot on.
 * Saved answers used by the actions: child_name, grade, interest, parent_name, email, message (see the enquiry action).
 */
export interface BotTemplate { key: string; name: string; description: string; icon: string; trigger_type: 'keyword' | 'first_message' | 'ad' | 'fallback'; keywords: string[]; match_mode: 'exact' | 'contains'; priority: number; definition: Definition }

export const TEMPLATES: BotTemplate[] = [
  {
    key: 'welcome_menu', icon: '👋', name: 'Welcome menu', priority: 10,
    description: 'Greets people who say hi and offers three choices: book a workshop, courses and fees, or talk to a person.',
    trigger_type: 'keyword', keywords: ['hi', 'hello', 'hey', 'hii', 'menu', 'start', 'namaste'], match_mode: 'exact',
    definition: { steps: [
      { id: 'welcome', type: 'buttons', name: 'Main menu', text: 'Hi {name}! 👋 Welcome to {org}. We run hands-on robotics, coding and AI classes for children. What would you like to do?',
        options: [{ label: 'Book a workshop', next: 'book' }, { label: 'Courses & fees', next: 'courses' }, { label: 'Talk to us', next: 'human' }] },
      { id: 'book', type: 'action', name: 'Start booking', action: 'booking', text: null, next: null },
      { id: 'courses', type: 'list', name: 'Courses', text: 'Which would you like to know about?', button: 'See topics',
        options: [{ label: 'Robotics courses', next: 'robotics' }, { label: 'Coding & AI', next: 'coding' }, { label: 'Fees', next: 'fees' }, { label: 'Timings & location', next: 'where' }] },
      { id: 'robotics', type: 'message', name: 'Robotics answer', text: '🤖 Robotics: children build and code real robots, step by step. [Edit: levels, grades and duration, e.g. Level 1 for Grades 3-6, 12 weeks.]', next: 'more' },
      { id: 'coding', type: 'message', name: 'Coding answer', text: '💻 Coding & AI: from block coding to Python and simple AI projects. [Edit: levels, grades and duration.]', next: 'more' },
      { id: 'fees', type: 'message', name: 'Fees answer', text: '💰 The first robot workshop is ₹299. [Edit: course fees and instalment options.]', next: 'more' },
      { id: 'where', type: 'message', name: 'Where answer', text: '📍 [Edit: your centre address and Google Maps link.] We are open Monday to Saturday, 9:00 to 19:00.', next: 'more' },
      { id: 'more', type: 'buttons', name: 'Anything else?', text: 'Anything else?', options: [{ label: 'Book a workshop', next: 'book' }, { label: 'Talk to us', next: 'human' }, { label: 'No, thanks', next: 'bye' }] },
      { id: 'human', type: 'action', name: 'Hand over', action: 'handoff', text: 'Sure! A counsellor will message you here shortly. 🙂', next: null },
      { id: 'bye', type: 'end', name: 'Goodbye', text: 'Thank you! Message "Hi" any time. 🤖' },
    ] },
  },
  {
    key: 'course_enquiry', icon: '📝', name: 'Course enquiry (collects details)', priority: 8,
    description: "Asks the child's name, grade, interest and a good time to call, then saves the enquiry in the CRM for a counsellor.",
    trigger_type: 'keyword', keywords: ['course', 'courses', 'admission', 'admissions', 'enquiry', 'enroll', 'enrol', 'join'], match_mode: 'contains',
    definition: { steps: [
      { id: 'intro', type: 'message', name: 'Intro', text: 'Happy to help! I will ask 4 quick questions so the right counsellor can call you.', next: 'child' },
      { id: 'child', type: 'question', name: "Child's name", text: "What is your child's name?", save_as: 'child_name', kind: 'name', next: 'grade' },
      { id: 'grade', type: 'question', name: 'Grade', text: 'Which grade is {child_name} in? (1 to 12)', save_as: 'grade', kind: 'grade', next: 'interest' },
      { id: 'interest', type: 'list', name: 'Interest', text: 'What interests {child_name} most?', button: 'Choose', options: [{ label: 'Robotics', next: 'time' }, { label: 'Coding', next: 'time' }, { label: 'AI', next: 'time' }, { label: 'Electronics', next: 'time' }, { label: 'Not sure yet', next: 'time' }] },
      { id: 'time', type: 'buttons', name: 'Call time', text: 'When is a good time to call you?', options: [{ label: 'Morning', next: 'save' }, { label: 'Afternoon', next: 'save' }, { label: 'Evening', next: 'save' }] },
      { id: 'save', type: 'action', name: 'Save enquiry', action: 'enquiry', text: null, next: 'thanks' },
      { id: 'thanks', type: 'end', name: 'Thank you', text: 'Thank you! ✅ A counsellor will call you in the {time_choice} about {interest_choice} for {child_name}. You can also book the ₹299 robot workshop: reply "Book".' },
    ] },
  },
  {
    key: 'faq', icon: '❓', name: 'Fees, timings and location (FAQ)', priority: 6,
    description: 'Answers the common questions from a menu. Edit each answer with your details.',
    trigger_type: 'keyword', keywords: ['fees', 'fee', 'price', 'cost', 'timings', 'timing', 'location', 'address', 'where'], match_mode: 'contains',
    definition: { steps: [
      { id: 'topics', type: 'list', name: 'Topics', text: 'Here are quick answers. Pick a topic:', button: 'Topics',
        options: [{ label: 'Fees', next: 'fees' }, { label: 'Batch timings', next: 'timings' }, { label: 'Location', next: 'where' }, { label: 'Age / grades', next: 'ages' }, { label: 'Online classes', next: 'online' }, { label: 'Something else', next: 'human' }] },
      { id: 'fees', type: 'message', name: 'Fees', text: '💰 Workshop: ₹299 (adjusted in the course fee if you join). [Edit: course fees per level and instalments.]', next: 'again' },
      { id: 'timings', type: 'message', name: 'Timings', text: '🕒 [Edit: weekday and weekend batch timings.]', next: 'again' },
      { id: 'where', type: 'message', name: 'Location', text: '📍 [Edit: address + Google Maps link.] Open Monday to Saturday, 9:00 to 19:00.', next: 'again' },
      { id: 'ages', type: 'message', name: 'Ages', text: '🎒 [Edit: which grades/ages each course is for.]', next: 'again' },
      { id: 'online', type: 'message', name: 'Online', text: '💻 [Edit: whether you run online batches and how they work.]', next: 'again' },
      { id: 'again', type: 'buttons', name: 'More?', text: 'Did that help?', options: [{ label: 'Another question', next: 'topics' }, { label: 'Book a workshop', next: 'book' }, { label: 'Talk to us', next: 'human' }] },
      { id: 'book', type: 'action', name: 'Start booking', action: 'booking', text: null, next: null },
      { id: 'human', type: 'action', name: 'Hand over', action: 'handoff', text: 'A counsellor will reply here shortly. 🙂', next: null },
    ] },
  },
  {
    key: 'talk_to_human', icon: '🙋', name: 'Talk to a person', priority: 20,
    description: 'When someone asks for a person, the bots pause for 24 hours for that number and your team is alerted.',
    trigger_type: 'keyword', keywords: ['agent', 'human', 'person', 'call me', 'callback', 'call back', 'talk to someone', 'counsellor', 'counselor'], match_mode: 'contains',
    definition: { steps: [
      { id: 'handoff', type: 'action', name: 'Hand over', action: 'handoff', text: 'Of course! A counsellor will message you here shortly. Our hours are Monday to Saturday, 9:00 to 19:00. 🙂', next: null },
    ] },
  },
  {
    key: 'ad_welcome', icon: '📣', name: 'Welcome from a WhatsApp ad', priority: 30,
    description: 'For people who tap a Click-to-WhatsApp ad: a short welcome and straight into booking the workshop.',
    trigger_type: 'ad', keywords: [], match_mode: 'exact',
    definition: { steps: [
      { id: 'hello', type: 'buttons', name: 'Ad welcome', text: 'Hi {name}! 🤖 Thanks for your interest in our robot workshop. In 90 minutes your child builds and codes a real robot. Shall we find a time?',
        options: [{ label: 'Yes, show times', next: 'book' }, { label: 'I have a question', next: 'human' }] },
      { id: 'book', type: 'action', name: 'Start booking', action: 'booking', text: null, next: null },
      { id: 'human', type: 'action', name: 'Hand over', action: 'handoff', text: 'Sure! A counsellor will reply here shortly.', next: null },
    ] },
  },
  {
    key: 'parent_help', icon: '👨‍👩‍👧', name: 'Parent help desk (enrolled families)', priority: 15,
    description: 'For families already in a batch: fees due with a pay link, next class, attendance and the latest progress note, only for the children registered to that number.',
    trigger_type: 'keyword', keywords: ['fees due', 'my fees', 'pay fees', 'next class', 'class time', 'attendance', 'progress', 'my child', 'help desk', 'family page', 'home'], match_mode: 'contains',
    definition: { steps: [
      { id: 'check', type: 'condition', name: 'Enrolled family?', rules: [{ when: 'known_parent', next: 'menu' }], else_next: 'new' },
      { id: 'menu', type: 'list', name: 'Help desk menu', text: 'Hi {name}! 👋 What would you like to see?', button: 'Choose',
        options: [{ label: 'Fees due', next: 'fees' }, { label: 'Next class', next: 'next_class' }, { label: 'Attendance', next: 'attendance' }, { label: 'Progress note', next: 'progress' }, { label: 'Invite a friend', next: 'refer' }, { label: 'My family page', next: 'home' }, { label: 'Talk to the centre', next: 'human' }] },
      { id: 'fees', type: 'action', name: 'Fees due', action: 'fees', text: null, next: 'more' },
      { id: 'next_class', type: 'action', name: 'Next class', action: 'next_class', text: null, next: 'more' },
      { id: 'attendance', type: 'action', name: 'Attendance', action: 'attendance', text: null, next: 'more' },
      { id: 'progress', type: 'action', name: 'Progress note', action: 'progress', text: null, next: 'more' },
      { id: 'refer', type: 'action', name: 'Invite a friend', action: 'refer', text: null, next: 'more' },
      { id: 'home', type: 'action', name: 'Family page link', action: 'home', text: null, next: 'more' },
      { id: 'more', type: 'buttons', name: 'Anything else?', text: 'Anything else?', options: [{ label: 'Back to menu', next: 'menu' }, { label: 'Talk to the centre', next: 'human' }, { label: 'No, thanks', next: 'bye' }] },
      { id: 'human', type: 'action', name: 'Hand over', action: 'handoff', text: 'Sure! Someone from the centre will reply here shortly. 🙂', next: null },
      { id: 'new', type: 'buttons', name: 'Not enrolled yet', text: 'This menu is for families already in a batch. How can we help you?', options: [{ label: 'Book a workshop', next: 'book' }, { label: 'Talk to us', next: 'human' }] },
      { id: 'book', type: 'action', name: 'Start booking', action: 'booking', text: null, next: null },
      { id: 'bye', type: 'end', name: 'Goodbye', text: 'Thank you! Message "help desk" any time. 🤖' },
    ] },
  },
  {
    key: 'camp_signup', icon: '🏕️', name: 'Holiday camp registration', priority: 12,
    description: 'Parents message "camp": shows the open holiday camps (dates, days, price) and books a seat inside WhatsApp, with the sibling offer. Asks questions first if they are unsure.',
    trigger_type: 'keyword', keywords: ['camp', 'summer camp', 'holiday camp', 'winter camp', 'vacation'], match_mode: 'contains',
    definition: { steps: [
      { id: 'hi', type: 'buttons', name: 'Welcome', text: 'Hi {name}! 🏕️ Our holiday robotics camps run for a few days at the same time each day: building, coding and lots of fun. Book a brother or sister too for the sibling offer.', options: [{ label: 'See camp dates', next: 'camps' }, { label: 'I have a question', next: 'ask' }] },
      { id: 'camps', type: 'action', name: 'Camp dates', action: 'camps', text: null, next: null },
      { id: 'ask', type: 'question', name: 'Their question', text: 'Sure! What would you like to know?', save_as: 'question', kind: 'text', next: 'ai' },
      { id: 'ai', type: 'ai', name: 'AI answer', text: null, next: 'after' },
      { id: 'after', type: 'buttons', name: 'Book now?', text: 'Would you like to see the camp dates?', options: [{ label: 'See camp dates', next: 'camps' }, { label: 'Talk to us', next: 'human' }] },
      { id: 'human', type: 'action', name: 'Hand over', action: 'handoff', text: 'Sure! A counsellor will reply here shortly.', next: null },
    ] },
  },
  {
    key: 'refer_friend', icon: '🎁', name: 'Refer a friend (enrolled families)', priority: 14,
    description: 'Families message "refer": they get their family\'s invite link, what a friend gets and what they get, with a one-tap WhatsApp share link.',
    trigger_type: 'keyword', keywords: ['refer', 'referral', 'invite', 'invite friend', 'refer a friend'], match_mode: 'contains',
    definition: { steps: [
      { id: 'link', type: 'action', name: 'Invite link', action: 'refer', text: null, next: 'more' },
      { id: 'more', type: 'buttons', name: 'Anything else?', text: 'Anything else?', options: [{ label: 'Talk to the centre', next: 'human' }, { label: 'No, thanks', next: 'bye' }] },
      { id: 'human', type: 'action', name: 'Hand over', action: 'handoff', text: 'Sure! Someone from the centre will reply here shortly. 🙂', next: null },
      { id: 'bye', type: 'end', name: 'Goodbye', text: 'Thank you for spreading the word! 💙' },
    ] },
  },
  {
    key: 'fallback', icon: '🤷', name: 'When no bot understands', priority: 0,
    description: 'Runs when a message matches no other bot (and the AI assistant, if on, did not answer). Offers the main choices.',
    trigger_type: 'fallback', keywords: [], match_mode: 'exact',
    definition: { steps: [
      { id: 'sorry', type: 'buttons', name: 'Fallback menu', text: "Sorry, I didn't quite get that. How can we help?", options: [{ label: 'Book a workshop', next: 'book' }, { label: 'Courses & fees', next: 'courses' }, { label: 'Talk to us', next: 'human' }] },
      { id: 'book', type: 'action', name: 'Start booking', action: 'booking', text: null, next: null },
      { id: 'courses', type: 'message', name: 'Courses', text: 'Reply "courses" to tell us about your child, or "fees" for quick answers.', next: null },
      { id: 'human', type: 'action', name: 'Hand over', action: 'handoff', text: 'A counsellor will reply here shortly. 🙂', next: null },
    ] },
  },
];
