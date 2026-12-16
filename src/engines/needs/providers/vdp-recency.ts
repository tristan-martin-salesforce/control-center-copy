/**
 * Which VDPs are "today's" in the Daily Review (pure). A VDP is recent when its opportunity or its account had an
 * activity row (a meeting, logged time) in the last 7 days or in the next 2: that is the work the seller is in now, so
 * its questions come first (tier 2). Every other VDP's questions are backfill (tier 3), asked after, one at a time, when
 * the user chooses. With no activity read at all (a persona without activity logging, a failed read) nothing can be told
 * apart, so every VDP counts as recent and the order is what it was.
 */
import type { VdpCoverageRow } from '@/contract';
import type { NeedsContext } from '../types';

const DAY = 24 * 3_600_000;
/** How far back activity makes a VDP "today's", and how far ahead (tomorrow's meeting is prep for today). */
export const RECENT_BACK_DAYS = 7;
export const RECENT_AHEAD_DAYS = 2;

export function vdpRecency(ctx: Pick<NeedsContext, 'nowMs' | 'activity'>): (v: Pick<VdpCoverageRow, 'opportunityId' | 'companyName'>) => boolean {
  const entries = ctx.activity?.entries;
  if (!entries) return () => true;
  const from = ctx.nowMs - RECENT_BACK_DAYS * DAY;
  const to = ctx.nowMs + RECENT_AHEAD_DAYS * DAY;
  const opps = new Set<string>();
  const accounts = new Set<string>();
  for (const e of entries) {
    const t = Date.parse(e.start);
    if (!(t >= from && t <= to) || e.status === 'dismissed') continue;
    if (e.oppId) opps.add(e.oppId);
    if (e.accountName) accounts.add(e.accountName.trim().toLowerCase());
  }
  return (v) => (!!v.opportunityId && opps.has(v.opportunityId)) || accounts.has(v.companyName.trim().toLowerCase());
}
