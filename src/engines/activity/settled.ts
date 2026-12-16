/**
 * To log's settled rows (D-104, Phase 2), pure: the proposed rows nothing needs to be asked about, so the Daily Review
 * can offer them as one approval instead of one question each (evidence from a real logging pass: ~2 in 3 rows were
 * approved unchanged, and 22 low-value internal rows were rubber-stamped).
 *
 *   looksRight  proposed, ended, already on an opp (or internal work) the engine itself set, not a guess, nothing flagged
 *               (a note that only informs, such as "CF forced", is not a flag), nothing missing (task type, hours), not
 *               on a canvas. Not internal evidence. (Evidence: in a real pass every miss was "no opp found", never a
 *               wrong opp, so a row the engine put on an opp is the settled case; a row it could not place is a question.)
 *   internal    proposed internal evidence: Slack / email / Drive / repo work that named no account (no meeting, no
 *               opp, 0.75 h or less). Cheap to approve in bulk, shown by day.
 *
 * The two sets never overlap. Approving is POST /time/settled/approve (the same `status: approved` patch a row's own
 * Approve makes); the caller re-checks each id with the same predicates, so a row that changed meanwhile is skipped.
 */
import type { ActivityEntry, LogCanvas, SettledRows } from '@/contract';
import { hasTarget } from '@/lib/time-internal';
import { appliedRowIds, type CanvasLike } from './to-log-count';
import { rowsIn, toLogBase, toLogRange } from './to-log-rows';

/** Internal evidence is "low value" up to this many hours (the evidence rows are 0.25-0.75 h). */
export const INTERNAL_EVIDENCE_MAX_H = 0.75;

const r2 = (n: number) => Math.round(n * 100) / 100;
const complete = (e: ActivityEntry, taskTypeRequired: boolean) => e.durationH > 0 && (!taskTypeRequired || !!e.taskType);

/** Slack / email / Drive / repo work that no account claimed: internal, no opp, no meeting behind it. */
export function isInternalEvidence(e: ActivityEntry): boolean {
  return e.internal && !e.oppId && !e.accountId && e.durationH <= INTERNAL_EVIDENCE_MAX_H && !e.sources.some((s) => s.kind === 'calendar');
}

export interface SettleInput {
  nowMs: number;
  taskTypeRequired: boolean;
  /** Rows on a staged or applied canvas are never settled (they are handed off). */
  applied: ReadonlySet<string>;
}

export type SettledKind = 'looksRight' | 'internal';

/** Which settled set a row belongs to, or null (the one predicate the read and the approve share). */
/** Notes the engine leaves on a row that inform and do not ask (a CF swap, an Org62 start that differs). */
const INFORMS = [/^CF forced:/i, /^Org62 start differs/i];
const flagged = (e: ActivityEntry): boolean => e.issues.some((i) => !INFORMS.some((p) => p.test(i)));

export function settledKindOf(e: ActivityEntry, i: SettleInput): SettledKind | null {
  if (e.status !== 'proposed' || e.canvasDraftId || i.applied.has(e.id) || e.fromOrg62 || Date.parse(e.end) > i.nowMs) return null;
  if (!complete(e, i.taskTypeRequired)) return null;
  if (isInternalEvidence(e)) return 'internal';
  return hasTarget(e) && e.confidence !== 'guess' && !flagged(e) ? 'looksRight' : null;
}

export function settledRows(input: { rows: readonly ActivityEntry[]; canvases?: readonly CanvasLike[] | readonly Pick<LogCanvas, 'state' | 'rowIds'>[] | null; nowMs: number; utcOffsetMinutes: number; taskTypeRequired: boolean }): SettledRows {
  const canvases = (input.canvases ?? []) as readonly CanvasLike[];
  const today = new Date(input.nowMs + input.utcOffsetMinutes * 60_000).toISOString().slice(0, 10);
  const set = rowsIn(input.rows, toLogRange({ rows: input.rows, canvases, taskTypeRequired: input.taskTypeRequired, base: toLogBase(today) }));
  const i: SettleInput = { nowMs: input.nowMs, taskTypeRequired: input.taskTypeRequired, applied: appliedRowIds(canvases) };
  const right: ActivityEntry[] = [];
  const internal: ActivityEntry[] = [];
  for (const e of set) {
    const k = settledKindOf(e, i);
    if (k === 'looksRight') right.push(e);
    else if (k === 'internal') internal.push(e);
  }
  const order = (a: ActivityEntry, b: ActivityEntry) => b.start.localeCompare(a.start) || (a.id < b.id ? -1 : 1);
  right.sort(order);
  internal.sort(order);
  const hours = (rows: readonly ActivityEntry[]) => r2(rows.reduce((s, e) => s + e.durationH, 0));
  const days = new Map<string, { count: number; hours: number }>();
  for (const e of internal) {
    const d = days.get(e.date) ?? { count: 0, hours: 0 };
    d.count += 1;
    d.hours = r2(d.hours + e.durationH);
    days.set(e.date, d);
  }
  return {
    looksRight: { ids: right.map((e) => e.id), count: right.length, hours: hours(right), why: 'The engine put each on an opp (or Internal), it is not a guess, nothing is flagged and nothing is missing' },
    internal: { ids: internal.map((e) => e.id), count: internal.length, hours: hours(internal), byDay: [...days.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1)).map(([day, v]) => ({ day, ...v })) },
  };
}
