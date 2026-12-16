/**
 * GET /time/settled and the id check of POST /time/settled/approve (D-104, Phase 2), over the DataSource's own reads, so
 * the mock and the db answer the same way (the pure rule is src/engines/activity/settled.ts). Local data only.
 */
import type { RouteInput, SettledRows } from '@/contract';
import { loggingProfile } from '@/engines/activity/persona';
import { settledRows } from '@/engines/activity/settled';
import { utcOffsetMs } from '@/engines/activity/time';
import { featureActive, personaOf } from '@/personas';
import { logCanvasesOf } from './log-canvases';
import type { DataSource } from './types';

/** The same window the Daily Review reads (14 weeks). */
const ACTIVITY_DAYS = 98;

export const EMPTY_SETTLED: SettledRows = {
  looksRight: { ids: [], count: 0, hours: 0, why: 'The engine put each on an opp (or Internal), it is not a guess, nothing is flagged and nothing is missing' },
  internal: { ids: [], count: 0, hours: 0, byDay: [] },
};

export async function settledVia(ds: DataSource, now: Date): Promise<SettledRows> {
  const settings = await ds.getSettings({} as RouteInput<'getSettings'>);
  const persona = personaOf(settings);
  if (!featureActive(persona, 'activityLogging')) return EMPTY_SETTLED;
  const nowMs = now.getTime();
  let offset = 0;
  try {
    offset = utcOffsetMs(nowMs, settings.profile.timezone || 'UTC');
  } catch {
    offset = 0;
  }
  const from = new Date(nowMs + offset - ACTIVITY_DAYS * 86_400_000).toISOString().slice(0, 10);
  const [activity, outbox] = await Promise.all([ds.getActivityLog({ query: { from } } as RouteInput<'getActivityLog'>), ds.getOutbox({} as RouteInput<'getOutbox'>)]);
  const canvases = logCanvasesOf([...outbox.admin.items, ...outbox.admin.applied].map((i) => i.draft), activity.entries, now);
  return settledRows({ rows: activity.entries, canvases, nowMs, utcOffsetMinutes: Math.round(offset / 60_000), taskTypeRequired: loggingProfile(persona).taskTypeRequired });
}

/** The ids that are still settled (in the request's order, once each), and why the rest are left out. */
export function approvableIds(settled: SettledRows, ids: readonly string[]): { ok: string[]; skipped: Array<{ id: string; why: string }> } {
  const live = new Set([...settled.looksRight.ids, ...settled.internal.ids]);
  const ok: string[] = [];
  const skipped: Array<{ id: string; why: string }> = [];
  for (const id of new Set(ids)) {
    if (live.has(id)) ok.push(id);
    else skipped.push({ id, why: 'Not a settled row any more (it changed, was approved or logged, or is not one the engine is sure of)' });
  }
  return { ok, skipped };
}
