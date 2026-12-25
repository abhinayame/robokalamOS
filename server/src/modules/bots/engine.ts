import { z } from 'zod';

/**
 * Phase 31 / 32: the no-code WhatsApp bot. A flow is a list of steps; the first step runs first. Each step either says something and moves
 * on, waits for the person (buttons, list, question), branches by itself (condition), or hands something to the runtime (actions, media,
 * wait, AI, jump). `run` is pure: it takes the flow, where the person is, and what they sent, and returns the replies to send, the new
 * position, the actions for the runtime to carry out, and whether to carry on straight after those actions (or after a wait).
 * The simulator runs it as is.
 */
const id = z.string().trim().min(1).max(40).regex(/^[\w-]+$/, 'Step ids use letters, digits, - and _.');
const next = id.nullish();
const pos = z.object({ x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).nullish();   // where the step sits on the canvas
const name = z.string().max(60).nullish();
const text = (max: number) => z.string().trim().min(1, 'Write the message.').max(max);
const option = (max: number) => z.object({ label: z.string().trim().min(1, 'Name the option.').max(max, `Keep option names to ${max} characters (a WhatsApp limit).`), next });
const varName = z.string().trim().min(1).max(30).regex(/^[a-z_][a-z0-9_]*$/, 'Use lowercase letters, digits and _ (e.g. child_name).');
const httpsUrl = z.string().trim().min(10).max(1000).refine((u) => /^https:\/\/[^\s]+$/i.test(u) || (process.env.OUTBOUND_ALLOW_LOCAL === '1' && /^http:\/\/127\.0\.0\.1[:/]/.test(u)), 'Use an address that starts with https://');
const header = z.object({ name: z.string().trim().regex(/^[A-Za-z0-9-]{1,60}$/, 'Header names use letters, digits and -.'), value: z.string().max(500) });
export const ACTIONS = ['enquiry', 'booking', 'handoff', 'fees', 'next_class', 'attendance', 'progress', 'camps', 'refer', 'home', 'workshop_dates', 'workshop_request'] as const;
export const LEAD_STATUSES = ['new', 'contacted', 'interested', 'follow_up', 'demo_scheduled', 'demo_attended', 'converted', 'not_interested', 'lost'] as const;
export const CONDITIONS = ['known_parent', 'new_contact', 'office_hours', 'after_hours', 'answer_is', 'answer_contains', 'grade_between'] as const;
export const FIELD_KINDS = ['text', 'name', 'number', 'grade', 'email', 'phone', 'choice', 'date'] as const;
const formField = z.object({ key: varName, label: z.string().trim().min(1, 'Name the field.').max(40), kind: z.enum(FIELD_KINDS).default('text'), options: z.array(z.string().trim().min(1).max(30)).max(10).default([]), required: z.boolean().default(true) });
const rule = z.object({ when: z.enum(CONDITIONS), var: varName.nullish(), value: z.string().trim().max(100).nullish(), from: z.number().int().min(1).max(12).nullish(), to: z.number().int().min(1).max(12).nullish(), next });
export const stepSchema = z.discriminatedUnion('type', [
  z.object({ id, pos, name, type: z.literal('message'), text: text(4000), next }),
  z.object({ id, pos, name, type: z.literal('buttons'), text: text(1024), options: z.array(option(20)).min(1).max(3, 'WhatsApp allows up to 3 buttons. Use a list for more.') }),
  z.object({ id, pos, name, type: z.literal('list'), text: text(1024), button: z.string().trim().min(1).max(20).default('Choose'), options: z.array(option(24)).min(1).max(10, 'WhatsApp lists hold up to 10 options.') }),
  z.object({ id, pos, name, type: z.literal('question'), text: text(1024), save_as: varName, kind: z.enum(['text', 'name', 'number', 'grade', 'email', 'phone']).default('text'), next }),
  z.object({ id, pos, name, type: z.literal('action'), action: z.enum(ACTIONS), text: z.string().trim().max(1000).nullish(), next }),
  z.object({ id, pos, name, type: z.literal('end'), text: z.string().trim().max(4000).nullish() }),
  // Phase 32
  z.object({ id, pos, name, type: z.literal('condition'), rules: z.array(rule).min(1).max(8), else_next: next }),
  z.object({ id, pos, name, type: z.literal('media'), kind: z.enum(['image', 'document', 'video']), url: z.string().trim().url().max(1000).refine((u) => /^https:\/\//i.test(u), 'Use a link that starts with https://'), caption: z.string().trim().max(1000).nullish(), filename: z.string().trim().max(120).nullish(), next }),
  z.object({ id, pos, name, type: z.literal('wait'), seconds: z.number().int().min(5).max(7 * 86400), next }),
  z.object({ id, pos, name, type: z.literal('jump'), flow_id: z.string().uuid('Pick a bot to jump to.') }),
  z.object({ id, pos, name, type: z.literal('crm'), status: z.enum(LEAD_STATUSES).nullish(), hot: z.boolean().nullish(), note: z.string().trim().max(300).nullish(), next }),
  z.object({ id, pos, name, type: z.literal('ai'), text: z.string().trim().max(500).nullish(), next }),
  // Phase 33: a form. On WhatsApp (Cloud API) with a published Meta form it opens as one native screen; otherwise it asks field by field.
  z.object({ id, pos, name, type: z.literal('form'), text: text(1024), button: z.string().trim().min(1).max(20).default('Fill in'), fields: z.array(formField).min(1, 'Add a field.').max(8, 'Up to 8 fields.'),
    meta_flow_id: z.string().regex(/^\d{5,25}$/).nullish(), next }),
  // Phase 41: talk to other systems, update the contact, route, e-mail, send a template
  z.object({ id, pos, name, type: z.literal('api_request'), method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'), url: httpsUrl,
    headers: z.array(header).max(10).default([]), body: z.string().max(4000).nullish(), save: z.array(z.object({ var: varName, path: z.string().trim().min(1).max(120) })).max(10).default([]), next, error_next: next }),
  z.object({ id, pos, name, type: z.literal('webhook'), url: httpsUrl, sign_with: z.string().regex(/^[A-Za-z0-9_]{1,40}$/).nullish(), next }),
  z.object({ id, pos, name, type: z.literal('set_field'), field: z.string().regex(/^(name|email|city|custom\.[a-z][a-z0-9_]{0,39})$/, 'Choose a contact field.'), value: z.string().trim().max(200), next }),
  z.object({ id, pos, name, type: z.literal('assign_team'), team_id: z.string().uuid('Choose a team.'), auto: z.boolean().default(true), next }),
  z.object({ id, pos, name, type: z.literal('email'), to: z.string().trim().min(3).max(200).refine((v) => v === 'contact' || v === 'assignee' || /^[^\s@{}]+@[^\s@]+\.[^\s@]{2,}$/.test(v), 'Send to the contact, the assigned person, or an e-mail address.'),
    subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(4000), next }),
  z.object({ id, pos, name, type: z.literal('template'), template_id: z.string().uuid('Choose a template.'), params: z.array(z.object({ type: z.enum(['text', 'var']), value: z.string().trim().max(500) })).max(10).default([]), next }),
]);
export type Step = z.infer<typeof stepSchema>;
/** Every step a step can lead to (for checks, the canvas and analytics). */
export const targetsOf = (s: Step): string[] => [('next' in s ? s.next : null), ...('options' in s ? s.options.map((o) => o.next) : []), ...(s.type === 'condition' ? [...s.rules.map((r) => r.next), s.else_next] : []), ...(s.type === 'api_request' ? [s.error_next] : [])].filter(Boolean) as string[];
export const definitionSchema = z.object({ steps: z.array(stepSchema).min(1, 'Add at least one step.').max(80) }).superRefine((d, ctx) => {
  const ids = new Set<string>();
  d.steps.forEach((s, i) => { if (ids.has(s.id)) ctx.addIssue({ code: 'custom', message: `Two steps are called "${s.id}".`, path: ['steps', i, 'id'] }); ids.add(s.id); });
  d.steps.forEach((s, i) => {
    for (const t of targetsOf(s)) if (!ids.has(t)) ctx.addIssue({ code: 'custom', message: `Step "${s.name || s.id}" goes to "${t}", which does not exist.`, path: ['steps', i] });
    if (s.type === 'form') {
      const keys = new Set<string>();
      s.fields.forEach((f) => {
        if (keys.has(f.key)) ctx.addIssue({ code: 'custom', message: `Step "${s.name || s.id}": two fields save as "${f.key}".`, path: ['steps', i] }); keys.add(f.key);
        if (f.kind === 'choice' && f.options.length < 2) ctx.addIssue({ code: 'custom', message: `Step "${s.name || s.id}": "${f.label}" needs at least 2 choices.`, path: ['steps', i] });
      });
    }
    if (s.type === 'condition') s.rules.forEach((r) => {
      if (['answer_is', 'answer_contains', 'grade_between'].includes(r.when) && !r.var) ctx.addIssue({ code: 'custom', message: `Step "${s.name || s.id}": say which saved answer to check.`, path: ['steps', i] });
      if (r.when === 'grade_between' && (!r.from || !r.to || r.to < r.from)) ctx.addIssue({ code: 'custom', message: `Step "${s.name || s.id}": set a grade range.`, path: ['steps', i] });
    });
  });
});
export type Definition = z.infer<typeof definitionSchema>;

/** `enter`: the runtime resumes AT this step (after a wait, an AI answer or an action) instead of treating the next message as its answer. */
export interface State { step: string | null; vars: Record<string, string>; tries: number; enter?: boolean }
export interface Input { text: string; replyId?: string | null }
export type Out = { type: 'text'; text: string } | { type: 'buttons'; body: string; buttons: { id: string; title: string }[] } | { type: 'list'; body: string; button: string; rows: { id: string; title: string }[] }
  | { type: 'media'; kind: 'image' | 'document' | 'video'; url: string; caption?: string; filename?: string }
  | { type: 'flow'; body: string; button: string; flow_id: string; token: string };
export type Action = { action: (typeof ACTIONS)[number] | 'jump' | 'crm' | 'ai' | 'http' | 'set_field' | 'assign_team' | 'email' | 'template' | 'form'; vars: Record<string, string>; step?: string; params?: Record<string, unknown> };
/** resume: 'now' = carry on as soon as the actions are done; a number = carry on after that many seconds. */
export interface Result { out: Out[]; state: State | null; actions: Action[]; resume?: 'now' | number; visited: string[]; vars?: Record<string, string>; nav?: 'switch' | 'menu' }

/** {name}, {phone}, {org} and any saved answer ({child_name}, {grade} …). Unknown names are left blank. */
export const fill = (t: string, vars: Record<string, string>) => t.replace(/\{([a-z][a-z0-9_]*)\}/g, (_m, k) => vars[k] ?? '').replace(/[ \t]{2,}/g, ' ').trim();
/** After this many taps on options from earlier menus, the bot offers the main menu or a person instead of leaving the parent to guess. */
export const NUDGE_AFTER = 3;
const NUDGE = 'You have looked at a few options 😊 To see everything again, tap *Main menu*. If you would rather talk to our team, tap *Talk to a person*.';
/** A message that is clearly asking to start over, when it is not an answer to the question in front of the person. */
const MENU_WORDS = new Set(['menu', 'main menu', 'start again', 'start over', 'restart', 'మెనూ', 'ప్రధాన మెనూ', 'मेनू', 'मुख्य मेनू']);
/** Phase 37: the bot's own prompts (retries, hand-over) in Telugu and Hindi, chosen by the person's language (vars._lang). */
const SYS: Record<string, { te: string; hi: string }> = {
  'Please tap one of the options.': { te: 'దయచేసి ఇచ్చిన ఎంపికల్లో ఒకదాన్ని నొక్కండి.', hi: 'कृपया दिए गए विकल्पों में से एक चुनें।' },
  'Please type your answer.': { te: 'దయచేసి మీ సమాధానం టైప్ చేయండి.', hi: 'कृपया अपना जवाब लिखें।' },
  'Please type just the name (letters only).': { te: 'దయచేసి పేరు మాత్రమే టైప్ చేయండి.', hi: 'कृपया सिर्फ़ नाम लिखें।' },
  'Please reply with a number.': { te: 'దయచేసి ఒక సంఖ్యతో జవాబు ఇవ్వండి.', hi: 'कृपया एक संख्या लिखें।' },
  'Please reply with the grade as a number from 1 to 12.': { te: 'దయచేసి తరగతిని 1 నుండి 12 వరకు సంఖ్యగా టైప్ చేయండి.', hi: 'कृपया कक्षा 1 से 12 के बीच संख्या में लिखें।' },
  'Please type a 10 digit mobile number.': { te: 'దయచేసి 10 అంకెల మొబైల్ నంబర్ టైప్ చేయండి.', hi: 'कृपया 10 अंकों का मोबाइल नंबर लिखें।' },
  'No problem. A member of our team will help you.': { te: 'పర్వాలేదు. మా టీమ్ సభ్యులు మీకు సహాయం చేస్తారు.', hi: 'कोई बात नहीं। हमारी टीम का कोई सदस्य आपकी मदद करेगा।' },
  [NUDGE]: { te: 'మీరు కొన్ని ఎంపికలు చూశారు 😊 అన్నీ మళ్ళీ చూడాలంటే *ప్రధాన మెనూ* నొక్కండి. మా టీమ్‌తో మాట్లాడాలంటే *వ్యక్తితో మాట్లాడండి* నొక్కండి.', hi: 'आपने कुछ विकल्प देखे हैं 😊 सब कुछ फिर से देखने के लिए *मुख्य मेनू* दबाएँ। हमारी टीम से बात करनी हो तो *किसी से बात करें* दबाएँ।' },
  'Main menu': { te: 'ప్రధాన మెనూ', hi: 'मुख्य मेनू' },
  'Talk to a person': { te: 'వ్యక్తితో మాట్లాడండి', hi: 'किसी से बात करें' },
  'Sorry, some answers were missing. Let us try once more.': { te: 'క్షమించండి, కొన్ని సమాధానాలు రాలేదు. మళ్ళీ ప్రయత్నిద్దాం.', hi: 'माफ़ कीजिए, कुछ जवाब छूट गए। एक बार फिर कोशिश करते हैं।' },
};
export const sys = (text: string, vars: Record<string, string>) => { const l = vars._lang; return (l === 'te' || l === 'hi') && SYS[text] ? SYS[text]![l] : text; };
export const norm = (s: string) => s.toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{M}\p{N} ]+/gu, ' ').trim().replace(/\s+/g, ' ');   // \p{M}: Telugu / Hindi vowel signs stay part of the word

/** Checks one typed answer for a question or form field. Returns the cleaned value or an error to show. */
export function validate(kind: string, raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const v = raw.trim().replace(/\s+/g, ' ');
  if (!v || v === '[media]') return { ok: false, error: 'Please type your answer.' };
  if (kind === 'name' && !/^[\p{L}\p{M} .'-]{2,80}$/u.test(v)) return { ok: false, error: 'Please type just the name (letters only).' };
  if (kind === 'number' && !/^\d{1,9}$/.test(v)) return { ok: false, error: 'Please reply with a number.' };
  if (kind === 'grade') { const g = Number((v.match(/\d{1,2}/) ?? [])[0]); if (!(g >= 1 && g <= 12)) return { ok: false, error: 'Please reply with the grade as a number from 1 to 12.' }; return { ok: true, value: String(g) }; }
  if (kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return { ok: false, error: 'That does not look like an e-mail address. Please try again.' };
  if (kind === 'phone') { const d = v.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''); if (!/^[6-9]\d{9}$/.test(d)) return { ok: false, error: 'Please type a 10 digit mobile number.' }; return { ok: true, value: `+91${d}` }; }
  if (kind === 'date') {
    const m = v.match(/^(\d{4})-(\d{2})-(\d{2})/) ?? v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (!m) return { ok: false, error: 'Please type the date like 25/12/2026.' };
    const [y, mo, d] = m[1]!.length === 4 ? [m[1], m[2], m[3]] : [m[3], m[2], m[1]];
    const iso = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`; if (Number.isNaN(Date.parse(`${iso}T00:00:00Z`))) return { ok: false, error: 'Please type a real date like 25/12/2026.' };
    return { ok: true, value: iso };
  }
  return { ok: true, value: v.slice(0, 300) };
}

type Field = z.infer<typeof formField>;
/** Asks one form field (choices become buttons or a list). */
function askField(s: Extract<Step, { type: 'form' }>, i: number, vars: Record<string, string>, intro: boolean): Out[] {
  const f = s.fields[i]!; const out: Out[] = [];
  if (intro) out.push({ type: 'text', text: fill(s.text, vars) });
  const label = `${f.label}${f.required ? '' : ' (or type "skip")'}`;
  if (f.kind === 'choice') {
    const opts = f.options.map((o, k) => ({ id: `fld:${s.id}:${i}:${k}`, title: o }));
    out.push(opts.length <= 3 ? { type: 'buttons', body: label, buttons: opts } : { type: 'list', body: label, button: 'Choose', rows: opts });
  } else out.push({ type: 'text', text: f.kind === 'date' ? `${label} (e.g. 25/12/2026)` : label });
  return out;
}
function fieldAnswer(f: Field, sid: string, i: number, input: Input): { ok: true; value: string } | { ok: false; error: string } {
  if (!f.required && norm(input.text) === 'skip') return { ok: true, value: '' };
  if (f.kind === 'choice') {
    const pre = `fld:${sid}:${i}:`;
    let k = input.replyId?.startsWith(pre) ? Number(input.replyId.slice(pre.length)) : f.options.findIndex((o) => norm(o) === norm(input.text));
    if ((k < 0 || Number.isNaN(k)) && /^\d{1,2}$/.test(input.text.trim())) k = Number(input.text.trim()) - 1;
    return f.options[k] !== undefined ? { ok: true, value: f.options[k]! } : { ok: false, error: 'Please tap one of the options.' };
  }
  return validate(f.kind, input.text);
}
/** The answers sent back by a native WhatsApp form (a JSON object keyed by field key). */
function formReply(s: Extract<Step, { type: 'form' }>, json: string): Record<string, string> | null {
  let o: any; try { o = JSON.parse(json); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const got: Record<string, string> = {};
  for (const f of s.fields) {
    const raw = o[f.key] == null ? '' : String(o[f.key]);
    if (!raw) { if (f.required) return null; got[f.key] = ''; continue; }
    const v = f.kind === 'choice' ? (f.options.find((x, k) => x === raw || String(k) === raw) ?? null) : (() => { const r = validate(f.kind, raw); return r.ok ? r.value : null; })();
    if (v === null) return null; got[f.key] = v;
  }
  return got;
}

/** A tap on an option of a menu the person was shown earlier (not the one the bot is waiting on): the step and option it belongs to. */
function earlierTap(def: Definition, waiting: string | null, input: Input): { step: Extract<Step, { type: 'buttons' | 'list' }>; i: number } | null {
  const m = /^opt:(.+):(\d+)$/.exec(input.replyId ?? ''); if (!m || m[1] === waiting) return null;
  const s = def.steps.find((x) => x.id === m[1]);
  if (!s || (s.type !== 'buttons' && s.type !== 'list') || !s.options[Number(m[2])]) return null;
  return { step: s, i: Number(m[2]) };
}

/** Phase 53: an option's label may use {variables} (e.g. free workshop dates); an option whose label comes out empty is not shown. */
const shown = (step: Extract<Step, { type: 'buttons' | 'list' }>, vars: Record<string, string>) =>
  step.options.map((o, i) => ({ i, label: o.label.includes('{') ? fill(o.label, vars) : o.label })).filter((o) => o.label);
function answer(step: Step, input: Input, vars: Record<string, string> = {}): { ok: boolean; next?: string | null; value?: string; error?: string } {
  if (step.type === 'buttons' || step.type === 'list') {
    const opts = shown(step, vars);
    const byId = input.replyId?.startsWith(`opt:${step.id}:`) ? Number(input.replyId.split(':').pop()) : NaN;
    const t = norm(input.text);
    let hit = Number.isInteger(byId) ? opts.find((o) => o.i === byId) : opts.find((o) => norm(o.label) === t);
    if (!hit && /^\d{1,2}$/.test(t)) hit = opts[Number(t) - 1];                                    // "2" picks the second option shown
    if (!hit) return { ok: false, error: 'Please tap one of the options.' };
    return { ok: true, next: step.options[hit.i]!.next ?? null, value: hit.label };
  }
  if (step.type === 'question') { const r = validate(step.kind, input.text); return r.ok ? { ok: true, next: step.next ?? null, value: r.value } : { ok: false, error: r.error }; }
  return { ok: true, next: 'next' in step ? step.next ?? null : null };
}

function check(r: z.infer<typeof rule>, vars: Record<string, string>) {
  const v = r.var ? vars[r.var] ?? '' : '';
  switch (r.when) {
    case 'known_parent': return vars._known === '1';
    case 'new_contact': return vars._known !== '1';
    case 'office_hours': return vars._office === '1';
    case 'after_hours': return vars._office !== '1';
    case 'answer_is': return norm(v) === norm(r.value ?? '');
    case 'answer_contains': return !!r.value && ` ${norm(v)} `.includes(` ${norm(r.value)} `);
    case 'grade_between': { const g = Number(v); return g >= (r.from ?? 1) && g <= (r.to ?? 12); }
  }
}

/** Run a flow: from the start (state = null), from the step the person is answering, or (enter) at a step after a pause. */
export function run(def: Definition, state: State | null, input: Input, base: Record<string, string> = {}): Result {
  const vars = { ...base, ...(state?.vars ?? {}) };
  const r = runWith(def, state, input, vars);
  return { ...r, vars };
}
/**
 * Real chats are not tidy: a parent picks one option, reads the answer, then scrolls up and taps another option on the same (or an
 * older) menu, sometimes after the bot has finished. Such a tap is answered as a choice on that menu. After NUDGE_AFTER of them the
 * bot offers the main menu or a person. `_ended` as the waiting step means the bot had finished (the runtime and simulator pass it).
 */
function runWith(def: Definition, state: State | null, input: Input, vars: Record<string, string>): Result {
  const steps = new Map(def.steps.map((s) => [s.id, s]));
  const out: Out[] = []; const actions: Action[] = []; const visited: string[] = [];
  let cur: string | null = null; let nav: Result['nav'];
  const tap = state?.step && !state.enter ? earlierTap(def, state.step, input) : null;
  const typed = norm(input.text);
  const waiting = state?.step && !state.enter ? steps.get(state.step) : undefined;
  const wantsMenu = !!state?.step && !state.enter && (input.replyId === 'nav:menu' || (!input.replyId && MENU_WORDS.has(typed) && !(waiting && (waiting.type === 'buttons' || waiting.type === 'list') && answer(waiting, input, state?.vars ?? {}).ok)));
  if (state?.step && !state.enter && input.replyId === 'nav:human') {
    return { out: [{ type: 'text', text: sys('No problem. A member of our team will help you.', vars) }], state: null, actions: [{ action: 'handoff', vars }], visited };
  }
  if (wantsMenu) {
    vars._switches = '0'; delete vars._fi; nav = 'menu'; vars.last_message = input.text.slice(0, 500);
    cur = def.steps[0]!.id;
  } else if (tap) {
    const o = tap.step.options[tap.i]!;
    vars[`${tap.step.id}_choice`] = o.label; vars.last_message = input.text.slice(0, 500); delete vars._fi;
    vars._switches = String(Number(vars._switches ?? 0) + 1); nav = 'switch';
    cur = o.next ?? null;
  } else if (state?.step === '_ended') return { out, state: null, actions, visited };     // nothing to pick up
  else if (state?.step && state.enter) cur = state.step;
  else if (state?.step) {
    const w = steps.get(state.step);
    if (!w) return { out, state: null, actions, visited };
    if (w.type === 'form') {
      if (input.replyId === `form:${w.id}`) {                                // the native WhatsApp form was submitted
        const got = formReply(w, input.text);
        if (!got) { out.push({ type: 'text', text: sys('Sorry, some answers were missing. Let us try once more.', vars) }); out.push(...enterForm(w, vars)); return { out, state: { step: w.id, vars, tries: state.tries + 1 }, actions, visited }; }
        Object.assign(vars, got);
      } else {
        const i = Number(vars._fi ?? 0); const f = w.fields[i];
        if (!f) return { out, state: null, actions, visited };
        const r = fieldAnswer(f, w.id, i, input);
        if (!r.ok) {
          if (state.tries >= 2) return { out: [{ type: 'text', text: sys('No problem. A member of our team will help you.', vars) }], state: null, actions: [{ action: 'handoff', vars }], visited };
          out.push({ type: 'text', text: sys(r.error, vars) }); out.push(...askField(w, i, vars, false));
          return { out, state: { ...state, vars, tries: state.tries + 1 }, actions, visited };
        }
        vars[f.key] = r.value;
        if (i + 1 < w.fields.length) { vars._fi = String(i + 1); out.push(...askField(w, i + 1, vars, false)); return { out, state: { step: w.id, vars, tries: 0 }, actions, visited }; }
      }
      // Phase 52: a form answered field by field in the chat is kept in Form answers too (a native form is kept when it arrives)
      if (input.replyId !== `form:${w.id}`) actions.push({ action: 'form', vars: { ...vars }, step: w.id, params: { name: w.name || 'Form', data: Object.fromEntries(w.fields.map((f) => [f.key, vars[f.key] ?? ''])) } });
      delete vars._fi; vars.last_message = input.replyId === `form:${w.id}` ? '[form]' : input.text.slice(0, 500);
      cur = w.next ?? null;
    }
    const a: ReturnType<typeof answer> = w.type === 'form' ? { ok: true, next: cur } : answer(w, input, vars);
    if (!a.ok) {
      if (state.tries >= 2) return { out: [{ type: 'text', text: sys('No problem. A member of our team will help you.', vars) }], state: null, actions: [{ action: 'handoff', vars }], visited };   // stuck: hand over
      out.push({ type: 'text', text: sys(a.error!, vars) }); out.push(...say(w, vars));
      return { out, state: { ...state, vars, tries: state.tries + 1 }, actions, visited };
    }
    if (w.type === 'question') vars[w.save_as] = a.value!;
    else if (w.type === 'buttons' || w.type === 'list') vars[`${w.id}_choice`] = a.value!;
    if (w.type !== 'form') vars.last_message = input.text.slice(0, 500);
    cur = a.next ?? null;
  } else { cur = def.steps[0]!.id; vars.last_message = input.text.slice(0, 500); }
  const r = walk(def, steps, cur, vars, out, actions, visited);
  r.nav = nav;
  // the nudge: only while the chat is in the bot's hands (not after a hand-over or booking), and once every NUDGE_AFTER jumps
  const n = Number(vars._switches ?? 0);
  if (nav === 'switch' && n >= NUDGE_AFTER && n % NUDGE_AFTER === 0 && !r.actions.some((a) => ['handoff', 'booking', 'jump', 'camps'].includes(a.action))) {
    const nudge: Out = { type: 'buttons', body: sys(NUDGE, vars), buttons: [{ id: 'nav:menu', title: sys('Main menu', vars) }, { id: 'nav:human', title: sys('Talk to a person', vars) }] };
    if (r.resume === undefined) r.out.push(nudge); else vars._nudge = '1';                     // after a pause: sent when the bot stops to listen
  }
  if (r.resume === undefined && vars._nudge === '1' && nav !== 'switch') {
    delete vars._nudge;
    r.out.push({ type: 'buttons', body: sys(NUDGE, vars), buttons: [{ id: 'nav:menu', title: sys('Main menu', vars) }, { id: 'nav:human', title: sys('Talk to a person', vars) }] });
  }
  return r;
}

function walk(def: Definition, steps: Map<string, Step>, start: string | null, vars: Record<string, string>, out: Out[], actions: Action[], visited: string[]): Result {
  let cur = start;
  const pause = (nextId: string | null | undefined, resume: 'now' | number): Result => ({ out, actions, visited, resume, state: nextId ? { step: nextId, vars, tries: 0, enter: true } : null });

  for (let guard = 0; cur && guard < 40; guard++) {
    const s = steps.get(cur); if (!s) break;
    visited.push(s.id);
    switch (s.type) {
      case 'message': out.push({ type: 'text', text: fill(s.text, vars) }); cur = s.next ?? null; continue;
      case 'media': out.push({ type: 'media', kind: s.kind, url: s.url, ...(s.caption ? { caption: fill(s.caption, vars) } : {}), ...(s.filename ? { filename: s.filename } : {}) }); cur = s.next ?? null; continue;
      case 'condition': { const hit = s.rules.find((r) => check(r, vars)); cur = (hit ? hit.next : s.else_next) ?? null; continue; }
      case 'end': if (s.text) out.push({ type: 'text', text: fill(s.text, vars) }); return { out, state: null, actions, visited };
      case 'wait': return pause(s.next, s.seconds);
      case 'jump': actions.push({ action: 'jump', vars: { ...vars }, step: s.id, params: { flow_id: s.flow_id } }); return { out, state: null, actions, visited };
      case 'crm': actions.push({ action: 'crm', vars: { ...vars }, step: s.id, params: { status: s.status ?? null, hot: s.hot ?? null, note: s.note ? fill(s.note, vars) : null } }); cur = s.next ?? null; continue;
      case 'ai': actions.push({ action: 'ai', vars: { ...vars }, step: s.id, params: { question: s.text ? fill(s.text, vars) : vars.last_message ?? '' } }); return pause(s.next, 'now');
      case 'action': {
        if (s.text) out.push({ type: 'text', text: fill(s.text, vars) });
        actions.push({ action: s.action, vars: { ...vars }, step: s.id });
        if (s.action === 'booking' || s.action === 'handoff' || s.action === 'camps') return { out, state: null, actions, visited };   // the booking or a person takes over the chat
        return pause(s.next, 'now');                                     // the runtime sends the answer (fees, classes …), then carries on
      }
      case 'form': out.push(...enterForm(s, vars)); return { out, state: { step: s.id, vars, tries: 0 }, actions, visited };
      // Phase 41: the runtime carries these out, then carries on (an API answer can be saved into variables first)
      case 'api_request': actions.push({ action: 'http', vars: { ...vars }, step: s.id, params: { method: s.method, url: s.url, headers: s.headers, body: s.body ?? null, save: s.save, error_next: s.error_next ?? null } }); return pause(s.next, 'now');
      case 'webhook': actions.push({ action: 'http', vars: { ...vars }, step: s.id, params: { method: 'POST', url: s.url, headers: [], body: null, save: [], sign_with: s.sign_with ?? null } }); return pause(s.next, 'now');
      case 'set_field': actions.push({ action: 'set_field', vars: { ...vars }, step: s.id, params: { field: s.field, value: fill(s.value, vars) } }); return pause(s.next, 'now');
      case 'assign_team': actions.push({ action: 'assign_team', vars: { ...vars }, step: s.id, params: { team_id: s.team_id, auto: s.auto } }); return pause(s.next, 'now');
      case 'email': actions.push({ action: 'email', vars: { ...vars }, step: s.id, params: { to: s.to, subject: s.subject, body: s.body } }); return pause(s.next, 'now');
      case 'template': actions.push({ action: 'template', vars: { ...vars }, step: s.id, params: { template_id: s.template_id, params: s.params } }); return pause(s.next, 'now');
      default: out.push(...say(s, vars)); return { out, state: { step: s.id, vars, tries: 0 }, actions, visited };   // buttons, list, question: wait for the answer
    }
  }
  return { out, state: null, actions, visited };
}

/** Opens a form: the native WhatsApp form when it is published and the chat is on WhatsApp, else the first field. */
function enterForm(s: Extract<Step, { type: 'form' }>, vars: Record<string, string>): Out[] {
  if (s.meta_flow_id && vars._flows === '1') { delete vars._fi; return [{ type: 'flow', body: fill(s.text, vars), button: s.button, flow_id: s.meta_flow_id, token: `form:${s.id}` }]; }
  vars._fi = '0'; return askField(s, 0, vars, true);
}

function say(s: Step, vars: Record<string, string>): Out[] {
  if (s.type === 'buttons') return [{ type: 'buttons', body: fill(s.text, vars), buttons: shown(s, vars).map((o) => ({ id: `opt:${s.id}:${o.i}`, title: o.label })) }];
  if (s.type === 'list') return [{ type: 'list', body: fill(s.text, vars), button: s.button, rows: shown(s, vars).map((o) => ({ id: `opt:${s.id}:${o.i}`, title: o.label })) }];
  if (s.type === 'question') return [{ type: 'text', text: fill(s.text, vars) }];
  return [];
}

/** Does this message start this flow? Keywords match the whole message (exact) or any word/phrase inside it (contains). */
export function triggers(flow: { trigger_type: string; keywords: string[]; match_mode: string }, msg: { text: string; firstMessage: boolean; fromAd: boolean }) {
  if (flow.trigger_type === 'first_message') return msg.firstMessage;
  if (flow.trigger_type === 'ad') return msg.fromAd;
  if (flow.trigger_type !== 'keyword') return false;
  const t = norm(msg.text); if (!t) return false;
  return flow.keywords.some((k) => { const w = norm(k); return !!w && (flow.match_mode === 'contains' ? ` ${t} `.includes(` ${w} `) : t === w); });
}
