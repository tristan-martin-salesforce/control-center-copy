/**
 * "This also fixes N rows" (D-104, Phase 2), pure: if a row logs to an opp, which OTHER proposed rows would the rule
 * that answer teaches move to that same opp? It runs the real engine twice over the same rows: the learning the answer
 * would make (`planLearning`, the very change the db writes), then every other row that still needs an answer, read
 * through the rules as they would stand. A row is listed only when the engine, with the new rule, now puts that opp on
 * top and says the new (or strengthened) rule is why; the rule's kind names the reason. Nothing is written here.
 *
 *   same recurring series   the rule keys on the meeting's series
 *   same attendee domain    the rule keys on an external domain (or contact) of the account
 *   same account            any other key (a channel, a repo, a title word): the account's rows
 *
 * A row that already has a target (the engine's own opp on a calendar row) is moved only when the new rule is sure
 * (the settle line); a row you locked is never moved. The caller applies the list in ONE change set.
 */
import type { ActivityEntry, AlsoFixRow, CorrectionWhy } from '@/contract';
import { hasTarget } from '@/lib/time-internal';
import { rowAttribution, worldOfContract, type RowContext } from './row';
import { applyRuleChanges, planLearning, type RuleChange } from './rules';
import type { LearnedRule, RuleKind } from './types';

/** The attribution engine's settle line (src/lib/time-suggest.ts RULES_SETTLE). */
const SETTLED = 0.75;
/** The statuses a correction may still move: the app's proposals, not what you approved or logged. */
const MOVABLE = new Set<ActivityEntry['status']>(['needs_input', 'proposed']);

export const WHY_OF_KIND: Readonly<Record<RuleKind, CorrectionWhy>> = {
  series: 'same recurring series',
  domain: 'same attendee domain',
  person: 'same attendee domain',
  channel: 'same account',
  keyword: 'same account',
  repo: 'same account',
};

export interface CorrectionInput {
  entry: ActivityEntry;
  oppId: string;
  /** Every live row to consider (the caller may pass the whole log: the entry itself is skipped). */
  rows: readonly ActivityEntry[];
  ctx: RowContext;
  now: string;
  internalOk: boolean;
  newId: (k: { kind: RuleKind; pattern: string }) => string;
}

export interface CorrectionPlan {
  /** What the answer teaches (applied by the caller in the same change set as the row). */
  changes: RuleChange[];
  also: AlsoFixRow[];
}

export function planCorrection(i: CorrectionInput): CorrectionPlan {
  const opp = i.ctx.opps.find((o) => o.id === i.oppId);
  if (!opp) return { changes: [], also: [] };
  const rules: readonly LearnedRule[] = i.ctx.attribution?.rules ?? [];
  const ra = rowAttribution(i.entry, i.ctx, { internalOk: i.internalOk });
  const shown = ra.suggestion;
  const outcome = shown?.kind === 'opp' && shown.oppId === i.oppId ? 'accept' : 'edit';
  const changes = planLearning({ signal: ra.signal, chosen: { oppId: i.oppId, accountId: opp.accountId || null }, outcome, shown: shown ? { oppId: shown.oppId, accountId: null, internal: shown.kind === 'internal' } : null, world: worldOfContract(i.ctx) }, rules, i.now, i.newId);
  const kindOf = new Map(changes.filter((c) => c.after.enabled && c.after.hits > c.after.misses && c.after.oppId === i.oppId).map((c) => [c.after.id, c.after.kind] as const));
  if (!kindOf.size) return { changes, also: [] };
  const next: RowContext = { ...i.ctx, attribution: { ...(i.ctx.attribution ?? {}), rules: applyRuleChanges(rules, changes) } };
  const also: AlsoFixRow[] = [];
  for (const r of i.rows) {
    if (r.id === i.entry.id || !MOVABLE.has(r.status) || r.canvasDraftId || r.internal || r.oppId === i.oppId || r.userLockedFields.includes('oppId')) continue;
    const top = rowAttribution(r, next, { internalOk: i.internalOk }).attribution.top;
    if (!top || top.kind !== 'opp' || top.oppId !== i.oppId) continue;
    const rule = top.why.find((w) => w.code === 'rule' && !!w.ruleId && kindOf.has(w.ruleId));
    if (!rule?.ruleId) continue;
    if (hasTarget(r) && top.confidence < SETTLED) continue;
    also.push({ id: r.id, title: r.description, date: r.date, hours: r.durationH, why: WHY_OF_KIND[kindOf.get(rule.ruleId)!] });
  }
  also.sort((a, b) => a.date.localeCompare(b.date) || (a.id < b.id ? -1 : 1));
  return { changes, also };
}
