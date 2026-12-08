/** Normalise an Indian mobile to +91XXXXXXXXXX. Returns null when invalid. */
export function normalizeMobile(input: string | null | undefined): string | null {
  if (input == null) return null;
  let d = String(input).replace(/[\s\-().]/g, '');
  if (d === '') return null;
  if (d.startsWith('+')) d = d.slice(1);
  if (!/^\d+$/.test(d)) return null;
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  if (!/^[6-9]\d{9}$/.test(d)) return null;
  return `+91${d}`;
}

/**
 * SQL condition: the learner (alias `l`) belongs to this WhatsApp number, either as the learner's own number or as a parent's.
 * Some families give one number for both, some give the learner their own; either one is the existing customer's number.
 * `p` is the placeholder that holds the number (it may be used twice).
 */
export const ownsNumber = (p: string, l = 'l') =>
  `(${l}.mobile = ${p} OR ${l}.id IN (SELECT lp_n.learner_id FROM learner_parents lp_n JOIN parents pa_n ON pa_n.id = lp_n.parent_id AND pa_n.deleted_at IS NULL WHERE pa_n.mobile = ${p}))`;
