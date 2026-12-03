import { z } from 'zod';

/**
 * Phase 31: the no-code WhatsApp bot. A flow is a list of steps; the first step runs first. Each step either says something and moves on
 * (message, action) or waits for the person (buttons, list, question). Branches are "this option goes to that step".
 * `run` is pure: it takes the flow, where the person is, and what they sent, and returns the replies to send, the new position, and any
 * actions for the runtime to carry out (save an enquiry, hand over to a person, start the workshop booking). The simulator uses it as is.
 */
const id = z.string().trim().min(1).max(40).regex(/^[\w-]+$/, 'Step ids use letters, digits, - and _.');
const next = id.nullish();
const pos = z.object({ x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000) }).nullish();   // where the step sits on the canvas
const text = (max: number) => z.string().trim().min(1, 'Write the message.').max(max);
const option = (max: number) => z.object({ label: z.string().trim().min(1, 'Name the option.').max(max, `Keep option names to ${max} characters (a WhatsApp limit).`), next });
export const stepSchema = z.discriminatedUnion('type', [
  z.object({ id, pos, type: z.literal('message'), name: z.string().max(60).nullish(), text: text(4000), next }),
  z.object({ id, pos, type: z.literal('buttons'), name: z.string().max(60).nullish(), text: text(1024), options: z.array(option(20)).min(1).max(3, 'WhatsApp allows up to 3 buttons. Use a list for more.') }),
  z.object({ id, pos, type: z.literal('list'), name: z.string().max(60).nullish(), text: text(1024), button: z.string().trim().min(1).max(20).default('Choose'), options: z.array(option(24)).min(1).max(10, 'WhatsApp lists hold up to 10 options.') }),
  z.object({ id, pos, type: z.literal('question'), name: z.string().max(60).nullish(), text: text(1024), save_as: z.string().trim().min(1).max(30).regex(/^[a-z][a-z0-9_]*$/, 'Use lowercase letters, digits and _ (e.g. child_name).'),
    kind: z.enum(['text', 'name', 'number', 'grade', 'email']).default('text'), next }),
  z.object({ id, pos, type: z.literal('action'), name: z.string().max(60).nullish(), action: z.enum(['enquiry', 'booking', 'handoff']), text: z.string().trim().max(1000).nullish(), next }),
  z.object({ id, pos, type: z.literal('end'), name: z.string().max(60).nullish(), text: z.string().trim().max(4000).nullish() }),
]);
export type Step = z.infer<typeof stepSchema>;
export const definitionSchema = z.object({ steps: z.array(stepSchema).min(1, 'Add at least one step.').max(60) }).superRefine((d, ctx) => {
  const ids = new Set<string>();
  d.steps.forEach((s, i) => { if (ids.has(s.id)) ctx.addIssue({ code: 'custom', message: `Two steps are called "${s.id}".`, path: ['steps', i, 'id'] }); ids.add(s.id); });
  d.steps.forEach((s, i) => {
    const targets = [('next' in s ? s.next : null), ...('options' in s ? s.options.map((o) => o.next) : [])].filter(Boolean) as string[];
    for (const t of targets) if (!ids.has(t)) ctx.addIssue({ code: 'custom', message: `Step "${s.name || s.id}" goes to "${t}", which does not exist.`, path: ['steps', i] });
  });
});
export type Definition = z.infer<typeof definitionSchema>;

export interface State { step: string | null; vars: Record<string, string>; tries: number }
export interface Input { text: string; replyId?: string | null }
export type Out = { type: 'text'; text: string } | { type: 'buttons'; body: string; buttons: { id: string; title: string }[] } | { type: 'list'; body: string; button: string; rows: { id: string; title: string }[] };
export type Action = { action: 'enquiry' | 'booking' | 'handoff'; vars: Record<string, string> };
export interface Result { out: Out[]; state: State | null; actions: Action[] }

/** {name}, {phone}, {org} and any saved answer ({child_name}, {grade} …). Unknown names are left blank. */
export const fill = (t: string, vars: Record<string, string>) => t.replace(/\{([a-z][a-z0-9_]*)\}/g, (_m, k) => vars[k] ?? '').replace(/[ \t]{2,}/g, ' ').trim();
const norm = (s: string) => s.toLowerCase().replace(/[’']/g, '').replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().replace(/\s+/g, ' ');

/** What a waiting step does with an answer: the step to go to next (or null to stay and ask again) and the value to save. */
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
    return { ok: true, next: step.next ?? null, value: v.slice(0, 300) };
  }
  return { ok: true, next: 'next' in step ? step.next ?? null : null };
}

/** Run a flow: from the start (state = null) or from the step the person is answering. */
export function run(def: Definition, state: State | null, input: Input, base: Record<string, string> = {}): Result {
  const steps = new Map(def.steps.map((s) => [s.id, s]));
  const out: Out[] = []; const actions: Action[] = [];
  const vars = { ...base, ...(state?.vars ?? {}) };
  let cur: string | null;
  if (state?.step) {
    const w = steps.get(state.step);
    if (!w) return { out, state: null, actions };
    const a = answer(w, input);
    if (!a.ok) {
      if (state.tries >= 2) return { out: [{ type: 'text', text: 'No problem. A member of our team will help you.' }], state: null, actions: [{ action: 'handoff', vars }] };   // stuck: hand over
      out.push({ type: 'text', text: a.error! }); out.push(...say(w, vars));
      return { out, state: { ...state, vars, tries: state.tries + 1 }, actions };
    }
    if (w.type === 'question') vars[w.save_as] = a.value!;
    else if (w.type === 'buttons' || w.type === 'list') vars[`${w.id}_choice`] = a.value!;
    cur = a.next ?? null;
  } else cur = def.steps[0]!.id;

  for (let guard = 0; cur && guard < 25; guard++) {
    const s = steps.get(cur); if (!s) break;
    if (s.type === 'message') { out.push({ type: 'text', text: fill(s.text, vars) }); cur = s.next ?? null; continue; }
    if (s.type === 'action') {
      if (s.text) out.push({ type: 'text', text: fill(s.text, vars) });
      actions.push({ action: s.action, vars: { ...vars } });
      if (s.action === 'booking') return { out, state: null, actions };                         // the workshop booking takes over the chat
      cur = s.next ?? null; continue;
    }
    if (s.type === 'end') { if (s.text) out.push({ type: 'text', text: fill(s.text, vars) }); return { out, state: null, actions }; }
    out.push(...say(s, vars));
    return { out, state: { step: s.id, vars, tries: 0 }, actions };                              // wait for the answer
  }
  return { out, state: null, actions };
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
