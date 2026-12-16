/**
 * The Daily Review's order (D-104), pure: reviewTier ascending (0 overdue logging, 1 money, 2 today / this week,
 * 3 backfill), then rows that are not internal work before internal, then account name, then series, then date.
 * Stable: rows equal on every key keep the order they came in. A scope filters first (`time`, `org62`, `vdp`, `all`).
 */
import type { NeedRow, NeedsPayload, NeedsScope, ReviewScope } from '@/contract';
import { DEFAULT_TIER, ESTIMATE_SEC, REVIEW_SCOPE, isInternalKey } from './review';

/** The row with its review fields filled from its kind where the provider left them out. */
export function withReviewDefaults(r: NeedRow): NeedRow {
  return { ...r, reviewScope: r.reviewScope ?? REVIEW_SCOPE[r.kind], reviewTier: r.reviewTier ?? DEFAULT_TIER[r.kind], estimateSec: r.estimateSec ?? ESTIMATE_SEC[r.kind] };
}

const seriesOf = (r: NeedRow) => {
  const s = r.batchKey?.split('|')[2];
  return !s || s === 'none' ? '' : s;
};
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The comparison the review sorts by (ties return 0: Array.sort is stable). */
export function reviewOrder(a: NeedRow, b: NeedRow): number {
  return (
    (a.reviewTier ?? 2) - (b.reviewTier ?? 2) ||
    Number(isInternalKey(a.batchKey)) - Number(isInternalKey(b.batchKey)) ||
    cmp((a.account?.label ?? '').toLowerCase(), (b.account?.label ?? '').toLowerCase()) ||
    cmp(seriesOf(a), seriesOf(b)) ||
    Date.parse(a.since) - Date.parse(b.since)
  );
}

/**
 * A missed opp is also a Triage guess (same opp, the same Claim). In a review the Org62 lane's `missed_opp` row is the
 * one that stays: the standing `triage_guess` rows about an opp it names (subject `opp:<id>`) are dropped.
 */
export function withoutDuplicatedMissed(base: readonly NeedRow[], extra: readonly NeedRow[]): NeedRow[] {
  const opps = new Set(extra.filter((r) => r.reviewKind === 'missed_opp' && r.subject).map((r) => r.subject));
  return opps.size ? base.filter((r) => !(r.kind === 'triage_guess' && !r.reviewKind && r.subject && opps.has(r.subject))) : [...base];
}

/**
 * A VDP that has item-level questions (a value, a fix, the AE, an asset) is asked those, so its one-line company row
 * ("Update the Acme VDP · 3 items open") only repeats them: in a review the standing `vdp_change` rows whose id is in
 * `covered` (`vdpReviewRows`) are dropped. A VDP with no item question keeps its row (it carries what only you can do
 * in VDP, or what is staged and waits for your push).
 */
export function withoutDuplicatedVdpChanges(base: readonly NeedRow[], covered: ReadonlySet<string>): NeedRow[] {
  return covered.size ? base.filter((r) => !(r.kind === 'vdp_change' && !r.reviewKind && covered.has(r.id))) : [...base];
}

/** The rows a scope shows, ranked (review defaults filled in). `all` is every row. */
export function reviewQueue(rows: readonly NeedRow[], scope: NeedsScope = 'all'): NeedRow[] {
  return rows
    .map(withReviewDefaults)
    .filter((r) => scope === 'all' || r.reviewScope === scope)
    .sort(reviewOrder);
}

/** Seconds in all, and per scope, over ranked rows. */
export function reviewTotals(rows: readonly NeedRow[]): Pick<NeedsPayload, 'estimateSec' | 'byScope'> {
  const byScope: Partial<Record<ReviewScope, { count: number; estimateSec: number }>> = {};
  let estimateSec = 0;
  for (const r of rows) {
    const e = r.estimateSec ?? 0;
    const c = (byScope[r.reviewScope ?? REVIEW_SCOPE[r.kind]] ??= { count: 0, estimateSec: 0 });
    c.count += 1;
    c.estimateSec += e;
    estimateSec += e;
  }
  return { estimateSec, byScope: byScope as NeedsPayload['byScope'] };
}
