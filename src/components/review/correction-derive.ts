/**
 * "This also fixes N rows" (pure; tests/review/correction-derive.test.ts): where an accepted or picked answer's opp
 * comes from, and the words of the offer.
 */
import type { ReviewNeedRow } from './types';
import type { AlsoFix } from './correction-types';

/** The activity row a time question is about (`activity:<id>`), else null. */
export function activityIdOf(row: Pick<ReviewNeedRow, 'subject'>): string | null {
  const s = row.subject ?? '';
  return s.startsWith('activity:') ? s.slice('activity:'.length) || null : null;
}

/** The first `oppId` anywhere in a payload (a verb's call body, a choice's input). */
export function findOppId(x: unknown, depth = 0): string | null {
  if (!x || typeof x !== 'object' || depth > 4) return null;
  const o = x as Record<string, unknown>;
  if (typeof o.oppId === 'string' && o.oppId) return o.oppId;
  for (const v of Object.values(o)) {
    const hit = findOppId(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * The opp a decision on a time row sets: the picked choice's input, else the verb's own body (an Accept). Null for a
 * row that is not a time question or whose answer is not an opp (Internal, a task type).
 */
export function oppIdOfDecision(row: ReviewNeedRow, choiceId?: string): string | null {
  if (!activityIdOf(row)) return null;
  if (choiceId) {
    const c = row.choices?.find((x) => x.id === choiceId);
    return findOppId(c?.input) ?? null;
  }
  const verb = row.verbs.find((v) => v.primary) ?? row.verbs[0];
  return findOppId(verb?.call?.body);
}

/** The bar's headline: "This also fixes 3 rows". */
export const alsoLine = (n: number): string => `This also fixes ${n} ${n === 1 ? 'row' : 'rows'}`;

/** One listed row: "Tue Dec 1 · Acme sync · 1 h". */
export function alsoRowText(r: AlsoFix): string {
  const h = Math.round(r.hours * 100) / 100;
  return `${r.date} · ${r.title} · ${h} h`;
}

/** One reason line over the rows: the shared why when they all agree, else none (each row shows its own). */
export function sharedWhy(rows: readonly AlsoFix[]): string | null {
  const first = rows[0]?.why;
  return first && rows.every((r) => r.why === first) ? first : null;
}

export const applyLabel = (n: number): string => `Fix ${n === 1 ? 'it' : `all ${n}`}`;
