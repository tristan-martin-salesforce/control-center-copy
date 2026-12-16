/**
 * The two calm lines at the top of To log (pure; tests/time/settled-derive.test.ts):
 *   "42 rows look right · Approve all"      (why on hover, the rows on click)
 *   "2.5 h internal work · Approve"         (by day on click)
 * Approving is the page's bulk approve over the rows still waiting: one batch, one Undo toast.
 */
import type { ActivityEntry } from '@/contract';
import type { SettledDay, SettledRows } from './settled-types';

const r1 = (n: number) => Math.round(n * 10) / 10;
const hoursText = (h: number) => `${r1(h)} h`;

/** A row an approve can still act on: it is not already approved, logged or left out. */
const WAITING = new Set<string>(['proposed', 'needs_input']);
export const waitingRows = (ids: readonly string[], byId: ReadonlyMap<string, ActivityEntry>): ActivityEntry[] => ids.map((id) => byId.get(id)).filter((e): e is ActivityEntry => !!e && WAITING.has(e.status));

export const looksRightLine = (n: number): string => `${n} ${n === 1 ? 'row looks' : 'rows look'} right`;
export const internalLine = (hours: number): string => `${hoursText(hours)} internal work`;

/** "Tue, Dec 1 · 3 rows · 1.5 h". */
export function dayLine(d: SettledDay): string {
  const label = new Date(`${d.day}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${label} · ${d.count} ${d.count === 1 ? 'row' : 'rows'} · ${hoursText(d.hours)}`;
}

/** The toast's title; `k` is how many landed. */
export const approvedTitle = (what: 'looks-right' | 'internal', k: number): string => `${what === 'internal' ? 'Approved internal work' : 'Approved rows that looked right'}: ${k} ${k === 1 ? 'row' : 'rows'}`;

export interface SettledView {
  looksRight: { n: number; why: string; rows: ActivityEntry[] } | null;
  internal: { n: number; hours: number; byDay: SettledDay[]; rows: ActivityEntry[] } | null;
}

/** What the lines show: nothing for a section with no row waiting. Counts are the rows an approve would act on. */
export function settledView(s: SettledRows | null | undefined, byId: ReadonlyMap<string, ActivityEntry>): SettledView {
  if (!s) return { looksRight: null, internal: null };
  const lr = waitingRows(s.looksRight.ids, byId);
  const inr = waitingRows(s.internal.ids, byId);
  // before the log has loaded nothing resolves: show the route's own count; once rows resolve, count the ones waiting
  const loaded = byId.size > 0;
  const nLr = loaded ? lr.length : s.looksRight.count;
  const nIn = loaded ? inr.length : s.internal.count;
  return {
    looksRight: nLr > 0 ? { n: nLr, why: s.looksRight.why, rows: lr } : null,
    internal: nIn > 0 ? { n: nIn, hours: loaded ? r1(inr.reduce((h, e) => h + e.durationH, 0)) : s.internal.hours, byDay: s.internal.byDay, rows: inr } : null,
  };
}
