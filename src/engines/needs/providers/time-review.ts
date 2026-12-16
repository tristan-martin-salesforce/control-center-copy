/**
 * The Daily Review's time questions (D-104): one row per activity row that cannot log without an answer, asked one
 * at a time ("Which opp is the 1.5 h on Tue 24 Nov for?"). These are NOT in the standing queue (GET /needs stays one
 * aggregate time row): they appear only when a review asks (`?scope=`), so the sidebar count and Home do not change.
 *
 * Two questions: an opportunity pick (no opp, account or internal answer yet) and an approval (the scan held a row that
 * already has its target). The suggestion is the attribution engine's (`ActivityEntry.suggestion`); for a customer
 * row it cannot settle, the account's most active open opp from the rundown (hours, meetings and Slack in 4 weeks,
 * then last touch), with the next two as alternates showing their last activity. Task type and meeting type follow
 * from the opp: they are said in the suggestion's why, never asked. Accept and every alternate are one
 * `patchActivity` (audited, Undo); nothing here sends anything (*tenet: Draft, don't send*).
 */
import type { ActivityEntry, NeedChoice, NeedEvidence, NeedRow, NeedVerb, OppRundown, ReviewTier, RundownOpp, SourceRef } from '@/contract';
import { appliedRowIds, openNeedOf } from '@/engines/activity/to-log-count';
import { rowsIn, toLogBase, toLogRange } from '@/engines/activity/to-log-rows';
import { hasTarget } from '@/lib/time-internal';
import { annotateBatches, batchKeyOf, clip, ESTIMATE_SEC, evidenceOf } from '../review';
import { callVerb, isSnoozed, laterVerb, needRow, sinceOf, verb } from '../row';
import type { NeedsContext } from '../types';
import { KIND_URGENCY } from '../urgency';

const LIVE = new Set<ActivityEntry['status']>(['needs_input', 'proposed', 'approved']);
const DAY = 86_400_000;
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HREF = '/activity?view=needs';
/** The attribution engine's settle line (src/lib/time-suggest.ts RULES_SETTLE): above it the suggestion stands as is. */
const SETTLED = 0.75;

const r2 = (n: number) => Math.round(n * 100) / 100;

/** "Tue 24 Nov". */
export function dayLabel(day: string): string {
  const t = Date.parse(`${day}T00:00:00Z`);
  if (!Number.isFinite(t)) return day;
  const d = new Date(t);
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

type Question = 'opp' | 'approve';

/** Which question a live row asks (null: none; it logs, or is internal work, or is held for another reason). */
export function questionOf(e: ActivityEntry, applied: ReadonlySet<string>, taskTypeRequired: boolean): Question | null {
  if (e.internal || openNeedOf(e, applied, taskTypeRequired) !== 'fix') return null;
  if (!hasTarget(e)) return 'opp';
  return e.status === 'needs_input' ? 'approve' : null;
}

/** The live rows that ask a question, newest first (the server reads a rundown for each of the first few). */
export function reviewEntries(ctx: NeedsContext): ActivityEntry[] {
  const req = ctx.taskTypeRequired ?? true;
  const today = new Date(ctx.nowMs + ctx.utcOffsetMinutes * 60_000).toISOString().slice(0, 10);
  const all = ctx.activity?.entries ?? [];
  const set = rowsIn(all, toLogRange({ rows: all, canvases: ctx.canvases, taskTypeRequired: req, base: toLogBase(today) }));
  const applied = appliedRowIds(ctx.canvases);
  return set
    .filter((e) => LIVE.has(e.status) && !e.canvasDraftId && !applied.has(e.id) && questionOf(e, applied, req) !== null && !isSnoozed(ctx, 'time_ready_to_log', e.id))
    .sort((a, b) => b.start.localeCompare(a.start) || (a.id < b.id ? -1 : 1));
}

const SOURCE_KIND: Record<SourceRef['kind'], NeedEvidence['kind']> = { slack: 'slack', gmail: 'mail', calendar: 'calendar', drive: 'doc', gemini: 'note', org62: 'org62', vdp: 'other', claude: 'session', manual: 'other' };

interface Candidate {
  oppId: string;
  name: string;
  accountName: string | null;
  why: string;
  confidence: number;
  lastTouchAt: string | null;
  activity: number;
}

const ago = (iso: string | null, nowMs: number): string | null => {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return null;
  const d = Math.max(0, Math.floor((nowMs - t) / DAY));
  return d === 0 ? 'last activity today' : `last activity ${d} d ago`;
};

const activityOf = (o: RundownOpp) => o.hours4w * 4 + o.meetings4w * 2 + o.slack4w * 0.5;

/** The row's candidate opps: the engine's own ranked list, then the rundown's (one entry per opp). */
function candidatesOf(e: ActivityEntry, rundown: OppRundown | undefined): Candidate[] {
  const by = new Map<string, Candidate>();
  for (const s of e.suggestions ?? (e.suggestion ? [e.suggestion] : [])) {
    if (s.kind !== 'opp' || !s.oppId) continue;
    by.set(s.oppId, { oppId: s.oppId, name: s.oppName ?? s.oppId, accountName: s.accountName, why: s.reason, confidence: s.confidence, lastTouchAt: null, activity: 0 });
  }
  for (const o of rundown?.opps ?? []) {
    const cur = by.get(o.oppId);
    by.set(o.oppId, { oppId: o.oppId, name: o.name, accountName: o.accountName, why: cur?.why ?? o.why ?? 'Recent work on it', confidence: cur?.confidence ?? o.confidence, lastTouchAt: o.lastTouchAt, activity: activityOf(o) });
  }
  return [...by.values()];
}

/** Settled engine pick first; otherwise the account's most active open opp first, then by the engine's confidence. */
function rankCandidates(e: ActivityEntry, list: Candidate[]): Candidate[] {
  const top = e.suggestion?.kind === 'opp' ? e.suggestion : null;
  if (top?.oppId && top.confidence >= SETTLED) return [...list].sort((a, b) => Number(b.oppId === top.oppId) - Number(a.oppId === top.oppId) || b.confidence - a.confidence);
  return [...list].sort((a, b) => b.activity - a.activity || (Date.parse(b.lastTouchAt ?? '') || 0) - (Date.parse(a.lastTouchAt ?? '') || 0) || b.confidence - a.confidence || (a.oppId < b.oppId ? -1 : 1));
}

export function tierOf(date: string, today: string, dcOpps: ReadonlySet<string>, oppIds: readonly string[]): ReviewTier {
  const t = Date.parse(`${today}T00:00:00Z`);
  const monday = t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;
  const d = Date.parse(`${date}T00:00:00Z`);
  const base: ReviewTier = d >= monday ? 2 : d >= monday - 7 * DAY ? 0 : 3;
  return oppIds.some((o) => dcOpps.has(o)) ? (Math.min(base, 1) as ReviewTier) : base;
}

/** What a row's patch is: the answer, plus Approved when that answer completes a row the scan held. */
function patchOf(e: ActivityEntry, answer: { oppId?: string; internal?: boolean }, taskTypeRequired: boolean): Record<string, unknown> {
  const complete = e.durationH > 0 && (!taskTypeRequired || !!e.taskType);
  const approves = answer.internal ? e.status === 'needs_input' || e.status === 'proposed' : e.status === 'needs_input' && complete;
  return { ...answer, ...(approves ? { status: 'approved' } : {}) };
}

function rowOf(e: ActivityEntry, q: Question, ctx: NeedsContext, today: string, dcOpps: ReadonlySet<string>): NeedRow {
  const req = ctx.taskTypeRequired ?? true;
  const hrs = `${r2(e.durationH)} h`;
  const day = dayLabel(e.date);
  const ranked = q === 'opp' ? rankCandidates(e, candidatesOf(e, ctx.rundowns?.[e.id])) : [];
  const best = ranked[0] ?? null;
  const taskNote = [e.taskType ?? null, e.meetingType ?? null].filter(Boolean).join(' · ');
  const body = (patch: Record<string, unknown>) => ({ ifVersion: e.version, patch });
  const params = { id: e.id };
  const verbs: NeedVerb[] = [];
  const choices: NeedChoice[] = [];
  let suggestion: NeedRow['suggestion'] = null;

  if (q === 'opp') {
    const internalOk = e.meetingType !== 'CF';
    const alts = ranked.slice(1, internalOk ? 3 : 4);
    if (best) {
      verbs.push(callVerb({ id: 'accept', label: `Log to ${best.name}`, kbd: 'a', primary: true, route: 'patchActivity', params, body: body(patchOf(e, { oppId: best.oppId }, req)), undoable: true, feature: 'activityLogging' }));
      const sure = e.suggestion?.oppId === best.oppId ? e.suggestion.confidence : best.confidence;
      suggestion = { label: best.name, why: [best.why, ago(best.lastTouchAt, ctx.nowMs), taskNote ? `Task type follows the opp: ${taskNote}` : null].filter(Boolean).join(' · '), confidence: sure >= SETTLED ? 'sure' : sure >= 0.5 ? 'likely' : 'unsure' };
      for (const a of alts) choices.push({ id: `opp:${a.oppId}`, label: a.name, detail: [a.accountName, ago(a.lastTouchAt, ctx.nowMs) ?? a.why].filter(Boolean).join(' · ') || null, verb: 'accept', input: body(patchOf(e, { oppId: a.oppId }, req)) });
    }
    if (internalOk && best) choices.push({ id: 'internal', label: 'Internal', detail: 'No customer: logs with Related To empty', verb: 'accept', input: body(patchOf(e, { internal: true }, req)) });
    if (!best && e.suggestion?.kind === 'internal') suggestion = { label: 'Internal', why: e.suggestion.reason, confidence: e.suggestion.confidence >= SETTLED ? 'sure' : 'likely' };
    verbs.push(verb({ id: 'edit', label: best ? 'Pick another' : 'Pick the opp', kbd: 'e', primary: !best, href: HREF, feature: 'activityLogging' }));
  } else {
    verbs.push(callVerb({ id: 'accept', label: 'Approve', kbd: 'a', primary: true, route: 'patchActivity', params, body: body({ status: 'approved' }), undoable: true, feature: 'activityLogging' }));
    verbs.push(verb({ id: 'edit', label: 'Fix it', kbd: 'e', href: HREF, feature: 'activityLogging' }));
    suggestion = { label: e.oppName ?? e.accountName ?? 'As held', why: [e.why ?? e.issues[0] ?? 'The scan held it with a question', taskNote || null].filter(Boolean).join(' · '), confidence: 'likely' };
  }
  verbs.push(laterVerb('time_ready_to_log', e.id, e.description || `Activity ${day}`, ctx, 'activityLogging'));

  const evidence = evidenceOf([
    { label: 'Duration', detail: `${hrs} on ${day}`, at: e.start, kind: 'calendar' },
    ...e.sources.map((s): NeedEvidence => ({ label: s.label, url: s.url ?? null, at: s.at ?? null, kind: SOURCE_KIND[s.kind] ?? 'other' })),
    clip(e.logNote ?? e.description) ? { label: 'Note', detail: clip(e.logNote ?? e.description), kind: 'note' } : null,
    e.groundwork ? { label: 'Why here', detail: e.groundwork.text, kind: 'other' } : null,
  ]);
  // D-104 Phase 2: rows like it share the recurring series; else the meeting's external attendee domain
  const series = e.dismissSource?.kind === 'series' ? `series:${e.dismissSource.key}` : e.attendeeDomains?.[0] ? `domain:${e.attendeeDomains[0]}` : null;
  const accountLabel = e.accountName ?? best?.accountName ?? null;
  const target = suggestion?.label === 'Internal' ? 'internal' : (best?.oppId ?? e.oppId ?? null);
  const src = e.sources.find((s) => !!s.url);
  const sooner = Date.parse(`${e.date}T00:00:00Z`) >= Date.parse(`${today}T00:00:00Z`);
  return needRow({
    kind: 'time_ready_to_log',
    sourceId: e.id,
    title: clip(e.description, 80) ?? `Activity on ${day}`,
    why: e.why ?? e.groundwork?.text ?? (q === 'opp' ? 'Needs an opportunity before it can log' : 'The scan held it with a question'),
    account: accountLabel ? { id: e.accountId ?? null, label: accountLabel, href: e.accountId ? `/deals/${e.accountId}` : null } : null,
    opp: e.oppId ? { id: e.oppId, label: e.oppName ?? e.oppId, href: null } : null,
    verbs,
    groupKey: sooner ? 'today' : 'admin',
    urgency: KIND_URGENCY.time_ready_to_log,
    since: sinceOf([e.start], ctx.nowMs),
    source: src?.url ? { label: src.label, url: src.url } : null,
    estimateMin: 1,
    confidence: suggestion?.confidence === 'sure' ? 'sure' : suggestion?.confidence === 'likely' ? 'likely' : 'guess',
    subject: `activity:${e.id}`,
    question: q === 'opp' ? `Which opp is the ${hrs} on ${day} for?` : `Approve the ${hrs} on ${day}${e.oppName ? ` for ${e.oppName}` : ''}?`,
    evidence,
    suggestion,
    choices: choices.slice(0, 3),
    batchKey: batchKeyOf('time_ready_to_log', e.accountId ?? accountLabel, series, target),
    batchWhy: null,
    estimateSec: ESTIMATE_SEC.time_ready_to_log,
    reviewTier: tierOf(e.date, today, dcOpps, ranked.slice(0, 3).map((c) => c.oppId)),
    reviewScope: 'time',
  });
}

/** The per-activity-row questions (empty when the persona does not log time). */
export function timeReviewRows(ctx: NeedsContext): NeedRow[] {
  if (!ctx.features.has('activityLogging')) return [];
  const req = ctx.taskTypeRequired ?? true;
  const today = new Date(ctx.nowMs + ctx.utcOffsetMinutes * 60_000).toISOString().slice(0, 10);
  const applied = appliedRowIds(ctx.canvases);
  const dcOpps = new Set((ctx.dc?.enabled ? ctx.dc.suggestions : []).filter((s) => s.state === 'new').map((s) => s.oppId));
  const rows = reviewEntries(ctx).map((e) => rowOf(e, questionOf(e, applied, req)!, ctx, today, dcOpps));
  return annotateBatches(rows);
}
