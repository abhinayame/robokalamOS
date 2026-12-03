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
export const ACTIONS = ['enquiry', 'booking', 'handoff', 'fees', 'next_class', 'attendance', 'progress'] as const;
export const LEAD_STATUSES = ['new', 'contacted', 'interested', 'follow_up', 'demo_scheduled', 'demo_attended', 'converted', 'not_interested', 'lost'] as const;
export const CONDITIONS = ['known_parent', 'new_contact', 'office_hours', 'after_hours', 'answer_is', 'answer_contains', 'grade_between'] as const;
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
]);
export type Step = z.infer<typeof stepSchema>;
/** Every step a step can lead to (for checks, the canvas and analytics). */
export const targetsOf = (s: Step): string[] => [('next' in s ? s.next : null), ...('options' in s ? s.options.map((o) => o.next) : []), ...(s.type === 'condition' ? [...s.rules.map((r) => r.next), s.else_next] : [])].filter(Boolean) as string[];
export const definitionSchema = z.object({ steps: z.array(stepSchema).min(1, 'Add at least one step.').max(80) }).superRefine((d, ctx) => {
  const ids = new Set<string>();
  d.steps.forEach((s, i) => { if (ids.has(s.id)) ctx.addIssue({ code: 'custom', message: `Two steps are called "${s.id}".`, path: ['steps', i, 'id'] }); ids.add(s.id); });
  d.steps.forEach((s, i) => {
    for (const t of targetsOf(s)) if (!ids.has(t)) ctx.addIssue({ code: 'custom', message: `Step "${s.name || s.id}" goes to "${t}", which does not exist.`, path: ['steps', i] });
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
  | { type: 'media'; kind: 'image' | 'document' | 'video'; url: string; caption?: string; filename?: string };
export type Action = { action: (typeof ACTIONS)[number] | 'jump' | 'crm' | 'ai'; vars: Record<string, string>; step?: string; params?: Record<string, unknown> };
/** resume: 'now' = carry on as soon as the actions are done; a number = carry on after that many seconds. */
export interface Result { out: Out[]; state: State | null; actions: Action[]; resume?: 'now' | number; visited: string[] }

/** {name}, {phone}, {org} and any saved answer ({child_name}, {grade} …). Unknown names are left blank. */
export const fill = (t: string, vars: Record<string, string>) => t.replace(/\{([a-z][a-z0-9_]*)\}/g, (_m, k) => vars[k] ?? '').replace(/[ \t]{2,}/g, ' ').trim();
export const norm = (s: string) => s.toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().replace(/\s+/g, ' ');

function answer(step: Step, input: Input): { ok: boolean; next?: string | null; value?: string; error?: string } {
  if (step.type === 'buttons' || step.type === 'list') {
    const byId = input.replyId?.startsWith(`opt:${step.id}:`) ? Number(input.replyId.split(':').pop()) : NaN;
    const t = norm(input.text);
    let i = Number.isInteger(byId) && step.options[byId] ? byId : step.options.findIndex((o) => norm(o.label) === t);
    if (i < 0 && /^\d{1,2}$/.test(t) && step.options[Number(t) - 1]) i = Number(t) - 1;          // "2" picks the second option
    if (i < 0) return { ok: false, error: 'Please tap one of the options.' };
    return { ok: true, next: step.options[i]!.next ?? null, value: step.options[i]!.label };
  }
  if (step.type === 'question') {
    const v = input.text.trim().replace(/\s+/g, ' ');
    if (!v || v === '[media]') return { ok: false, error: 'Please type your answer.' };
    if (step.kind === 'name' && !/^[\p{L} .'-]{2,80}$/u.test(v)) return { ok: false, error: 'Please type just the name (letters only).' };
    if (step.kind === 'number' && !/^\d{1,9}$/.test(v)) return { ok: false, error: 'Please reply with a number.' };
    if (step.kind === 'grade') { const g = Number((v.match(/\d{1,2}/) ?? [])[0]); if (!(g >= 1 && g <= 12)) return { ok: false, error: 'Please reply with the grade as a number from 1 to 12.' }; return { ok: true, next: step.next ?? null, value: String(g) }; }
    if (step.kind === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return { ok: false, error: 'That does not look like an e-mail address. Please try again.' };
    if (step.kind === 'phone') { const d = v.replace(/\D/g, '').replace(/^(91|0)(?=\d{10}$)/, ''); if (!/^[6-9]\d{9}$/.test(d)) return { ok: false, error: 'Please type a 10 digit mobile number.' }; return { ok: true, next: step.next ?? null, value: `+91${d}` }; }
    return { ok: true, next: step.next ?? null, value: v.slice(0, 300) };
  }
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
  const steps = new Map(def.steps.map((s) => [s.id, s]));
  const out: Out[] = []; const actions: Action[] = []; const visited: string[] = [];
  const vars = { ...base, ...(state?.vars ?? {}) };
  let cur: string | null;
  if (state?.step && state.enter) cur = state.step;
  else if (state?.step) {
    const w = steps.get(state.step);
    if (!w) return { out, state: null, actions, visited };
    const a = answer(w, input);
    if (!a.ok) {
      if (state.tries >= 2) return { out: [{ type: 'text', text: 'No problem. A member of our team will help you.' }], state: null, actions: [{ action: 'handoff', vars }], visited };   // stuck: hand over
      out.push({ type: 'text', text: a.error! }); out.push(...say(w, vars));
      return { out, state: { ...state, vars, tries: state.tries + 1 }, actions, visited };
    }
    if (w.type === 'question') vars[w.save_as] = a.value!;
    else if (w.type === 'buttons' || w.type === 'list') vars[`${w.id}_choice`] = a.value!;
    vars.last_message = input.text.slice(0, 500);
    cur = a.next ?? null;
  } else { cur = def.steps[0]!.id; vars.last_message = input.text.slice(0, 500); }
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
        if (s.action === 'booking' || s.action === 'handoff') return { out, state: null, actions, visited };   // the booking or a person takes over the chat
        return pause(s.next, 'now');                                     // the runtime sends the answer (fees, classes …), then carries on
      }
      default: out.push(...say(s, vars)); return { out, state: { step: s.id, vars, tries: 0 }, actions, visited };   // buttons, list, question: wait for the answer
    }
  }
  return { out, state: null, actions, visited };
}

function say(s: Step, vars: Record<string, string>): Out[] {
  if (s.type === 'buttons') return [{ type: 'buttons', body: fill(s.text, vars), buttons: s.options.map((o, i) => ({ id: `opt:${s.id}:${i}`, title: o.label })) }];
  if (s.type === 'list') return [{ type: 'list', body: fill(s.text, vars), button: s.button, rows: s.options.map((o, i) => ({ id: `opt:${s.id}:${i}`, title: o.label })) }];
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
