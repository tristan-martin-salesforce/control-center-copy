/**
 * The Daily Review's Org62 lane (D-104, Phase 2): three kinds of question about what Org62 holds, each answered through
 * the route its own page already uses (so the audit entry and Undo are the page's), and none of them sends anything:
 *
 *   org62_event_update  a proposed correction to an Event already in Org62 (History ▸ Corrections, GET /time/updates):
 *                       Approve puts it on the next logging canvas (you Apply that), Dismiss drops it
 *   org62_relog         a row Org62 does not have after all (deleted there, or its canvas ran without it): Log again
 *                       (back to approved, on the next canvas) or Leave out (D-65, POST /activity/:id/org62-resolve)
 *   missed_opp          an opp the sweep says you worked without a DC (GET /deals/missed): Claim drafts a DC request
 *                       for the next canvas; Dismiss remembers why
 *
 * They ride two existing kinds (no new NeedKind: `time_ready_to_log` for the first two, `dc_suggestion` for a missed opp),
 * told apart by `reviewKind` and a source id prefix (`update:`, `relog:`, `missed:`). They are NOT in the standing queue (GET /needs): they appear only when a review asks (`?scope=`), like the time
 * questions, so the sidebar count and Home do not change. Pure over the context the server read.
 */
import type { ActivityEntry, EventUpdateRow, MissedOpp, NeedEvidence, NeedRow } from '@/contract';
import { DELETED_IN_ORG62, needsRelog, org62CheckOf, ORG62_CHECK_PREFIX } from '@/engines/activity/org62-check';
import { annotateBatches, batchKeyOf, clip, evidenceKindOf, evidenceOf } from '../review';
import { callVerb, isSnoozed, laterVerb, needRow, sinceOf } from '../row';
import type { NeedsContext } from '../types';
import { KIND_URGENCY } from '../urgency';
import { dayLabel, tierOf } from './time-review';

/** Seconds each question takes: a glance at a correction or a re-log, a little longer to claim a DC. */
export const ESTIMATE_SEC_ORG62 = { event_correction: 15, not_in_org62: 15, missed_opp: 30 } as const;

const money = (n: number | null) => (n === null ? null : n >= 1_000_000 ? `$${Math.round(n / 100_000) / 10}M` : n >= 1000 ? `$${Math.round(n / 1000)}k` : `$${n}`);
const r2 = (n: number) => Math.round(n * 100) / 100;
const todayOf = (ctx: NeedsContext) => new Date(ctx.nowMs + ctx.utcOffsetMinutes * 60_000).toISOString().slice(0, 10);

// ---- Event corrections ----------------------------------------------------------------------------------------------

function updateRow(u: EventUpdateRow, ctx: NeedsContext, today: string): NeedRow {
  const params = { id: u.writeId };
  const day = u.date ? dayLabel(u.date) : null;
  const what = [u.label, day].filter(Boolean).join(' · ');
  const change = u.from !== null && u.to !== null ? `${u.fieldLabel} ${u.from} → ${u.to}` : u.summary;
  return needRow({
    kind: 'time_ready_to_log',
    sourceId: `update:${u.writeId}`,
    reviewKind: 'event_correction',
    title: `Correct ${u.fieldLabel} on ${u.label}`,
    why: u.reason,
    verbs: [
      callVerb({ id: 'accept', label: 'Approve correction', kbd: 'a', primary: true, route: 'patchEventUpdate', params, body: { action: 'approve' }, feature: 'activityLogging' }),
      callVerb({ id: 'dismiss', label: 'Dismiss', kbd: 'x', route: 'patchEventUpdate', params, body: { action: 'dismiss' }, feature: 'activityLogging' }),
      laterVerb('time_ready_to_log', `update:${u.writeId}`, `Correction: ${u.label}`, ctx, 'activityLogging'),
    ],
    groupKey: 'admin',
    urgency: KIND_URGENCY.time_ready_to_log,
    since: sinceOf([u.createdAt], ctx.nowMs),
    estimateMin: 1,
    confidence: 'likely',
    subject: `activity:${u.activityEntryId}`,
    question: `Change ${u.fieldLabel.toLowerCase()} on "${u.label}"${day ? ` (${day})` : ''} in Org62${u.from !== null && u.to !== null ? ` from ${u.from} to ${u.to}` : ''}?`,
    evidence: evidenceOf([
      u.from !== null ? { label: 'In Org62 now', detail: `${u.fieldLabel}: ${u.from}`, kind: 'org62' } : null,
      u.to !== null ? { label: 'Should be', detail: `${u.fieldLabel}: ${u.to}`, kind: 'other' } : null,
      { label: 'Why', detail: clip(u.reason), kind: 'other' },
      what ? { label: 'The row', detail: what, kind: 'calendar' } : null,
    ]),
    suggestion: { label: change, why: `${u.reason} · goes on your next logging canvas; nothing changes in Org62 until you Apply it`, confidence: 'likely' },
    choices: [],
    batchKey: batchKeyOf('time_ready_to_log', null, null, u.field),
    batchWhy: null,
    estimateSec: ESTIMATE_SEC_ORG62.event_correction,
    reviewTier: u.date ? tierOf(u.date, today, new Set(), []) : 2,
    reviewScope: 'org62',
  });
}

// ---- Not found in Org62 -----------------------------------------------------------------------------------------------

function relogRow(e: ActivityEntry, ctx: NeedsContext, today: string): NeedRow {
  const check = org62CheckOf(e);
  const deleted = check === 'deleted';
  const day = dayLabel(e.date);
  const hrs = `${r2(e.durationH)} h`;
  const params = { id: e.id };
  const body = (action: 'log_again' | 'leave_out') => ({ ifVersion: e.version, action });
  const why = deleted ? 'Its Event was deleted in Org62 after it was logged' : 'Its canvas ran, but Org62 has no Event for it (Slackbot skipped or failed it)';
  const note = e.issues.find((i) => i.startsWith(ORG62_CHECK_PREFIX) && i !== `${ORG62_CHECK_PREFIX}${DELETED_IN_ORG62}`) ?? null;
  const target = e.oppName ?? e.accountName ?? (e.internal ? 'Internal' : null);
  return needRow({
    kind: 'time_ready_to_log',
    sourceId: `relog:${e.id}`,
    reviewKind: 'not_in_org62',
    title: clip(e.description, 80) ?? `Activity on ${day}`,
    why,
    account: e.accountName ? { id: e.accountId ?? null, label: e.accountName, href: e.accountId ? `/deals/${e.accountId}` : null } : null,
    opp: e.oppId ? { id: e.oppId, label: e.oppName ?? e.oppId, href: null } : null,
    verbs: [
      callVerb({ id: 'accept', label: 'Log again', kbd: 'a', primary: true, route: 'resolveActivity', params, body: body('log_again'), undoable: true, feature: 'activityLogging' }),
      callVerb({ id: 'dismiss', label: 'Leave out', kbd: 'x', route: 'resolveActivity', params, body: body('leave_out'), undoable: true, feature: 'activityLogging' }),
      laterVerb('time_ready_to_log', `relog:${e.id}`, e.description || `Activity ${day}`, ctx, 'activityLogging'),
    ],
    groupKey: 'admin',
    urgency: KIND_URGENCY.time_ready_to_log,
    since: sinceOf([e.loggedAt, e.start], ctx.nowMs),
    estimateMin: 1,
    confidence: deleted ? 'guess' : 'likely',
    subject: `activity:${e.id}`,
    question: `The ${hrs} on ${day}${target ? ` for ${target}` : ''} is not in Org62. Log it again?`,
    evidence: evidenceOf([
      { label: 'Duration', detail: `${hrs} on ${day}`, at: e.start, kind: 'calendar' },
      { label: 'Org62 check', detail: note ? clip(note.slice(ORG62_CHECK_PREFIX.length)) : why, kind: 'org62' },
      ...e.sources.slice(0, 3).map((s): NeedEvidence => ({ label: s.label, url: s.url ?? null, at: s.at ?? null, kind: s.kind === 'org62' ? 'org62' : evidenceKindOf(s.label) })),
      clip(e.logNote ?? e.description) ? { label: 'Note', detail: clip(e.logNote ?? e.description), kind: 'note' } : null,
    ]),
    suggestion: deleted
      ? { label: 'Log again', why: `${why}. Leave it out if you removed it on purpose`, confidence: 'unsure' }
      : { label: 'Log again', why: `${why}. It goes on your next logging canvas`, confidence: 'likely' },
    choices: [],
    batchKey: batchKeyOf('time_ready_to_log', e.accountId ?? e.accountName, null, deleted ? 'deleted' : 'not_in_org62'),
    batchWhy: null,
    estimateSec: ESTIMATE_SEC_ORG62.not_in_org62,
    reviewTier: tierOf(e.date, today, new Set(), []),
    reviewScope: 'org62',
  });
}

// ---- Missed opps ------------------------------------------------------------------------------------------------------

/** The reasons a Dismiss offers as alternates (the first is the verb's own; src/components/deals/missed.ts has the page's list). */
const DISMISS = [
  { id: 'not_mine', label: 'Not my deal', reason: 'Not my deal' },
  { id: 'covered', label: 'Already covered', reason: 'Already covered' },
  { id: 'dead', label: 'Duplicate or dead opp', reason: 'Duplicate or dead opp' },
  { id: 'small', label: 'Too small to claim', reason: 'Too small to claim' },
] as const;

function missedRow(m: MissedOpp, ctx: NeedsContext): NeedRow {
  const params = { id: m.id };
  const claim = m.verdict === 'claim';
  const facts = [money(m.amount), m.stage, m.closeDate ? `closes ${m.closeDate}` : null].filter(Boolean).join(' · ');
  const dismiss = (r: (typeof DISMISS)[number]) => ({ reason: r.reason });
  return needRow({
    kind: 'dc_suggestion',
    sourceId: `missed:${m.id}`,
    reviewKind: 'missed_opp',
    title: `Claim a DC on ${m.oppName}`,
    why: [claim ? 'Clearly yours and missing a DC' : 'Maybe yours: check first', m.evidence[0] ?? null].filter(Boolean).join(' · '),
    account: { id: null, label: m.accountName, href: null },
    opp: m.oppId ? { id: m.oppId, label: m.oppName, href: null } : null,
    verbs: [
      callVerb({ id: 'claim', label: 'Claim', kbd: 'a', primary: claim, route: 'claimMissed', params, body: {}, undoable: true, feature: 'dealContributions' }),
      callVerb({ id: 'dismiss', label: 'Dismiss: not my deal', kbd: 'x', primary: !claim, route: 'dismissMissed', params, body: dismiss(DISMISS[0]), undoable: true, feature: 'dealContributions' }),
      laterVerb('dc_suggestion', `missed:${m.id}`, `Missed opp: ${m.oppName}`, ctx, 'dealContributions'),
    ],
    groupKey: 'deal',
    urgency: KIND_URGENCY.dc_suggestion,
    since: sinceOf([m.foundAt], ctx.nowMs),
    estimateMin: 2,
    confidence: claim ? 'likely' : 'guess',
    subject: m.oppId ? `opp:${m.oppId}` : null,
    question: claim ? `Claim a DC on ${m.oppName} (${m.accountName})?` : `Is ${m.oppName} (${m.accountName}) yours to claim?`,
    evidence: evidenceOf([
      facts ? { label: 'The opp', detail: facts, kind: 'org62' } : null,
      ...m.evidence.slice(0, 4).map((x): NeedEvidence => ({ label: clip(x, 80) ?? x, kind: evidenceKindOf(x) })),
      m.otherDcs.length ? { label: 'Other DCs on it', detail: clip(m.otherDcs.join(', ')), kind: 'org62' } : null,
    ]),
    suggestion: claim ? { label: 'Claim', why: m.evidence[0] ?? 'Your work is on this opp and no DC of yours is', confidence: 'likely' } : { label: 'Check first', why: 'Ambiguous: your work may be on a neighbouring opp', confidence: 'unsure' },
    // a verb's own alternates: the other reasons a Dismiss may give (max 3 choices)
    choices: DISMISS.slice(1).map((r) => ({ id: `dismiss:${r.id}`, label: r.label, detail: 'Dismiss, with this reason', verb: 'dismiss', input: dismiss(r) })),
    batchKey: batchKeyOf('dc_suggestion', m.accountName, null, m.oppId ?? m.oppName),
    batchWhy: null,
    estimateSec: ESTIMATE_SEC_ORG62.missed_opp,
    reviewTier: claim ? 1 : 2,
    reviewScope: 'org62',
  });
}

/** The Org62 lane's questions, for a scoped review (empty when the persona has neither logging nor DCs, or nothing was read). */
export function org62ReviewRows(ctx: NeedsContext): NeedRow[] {
  const today = todayOf(ctx);
  const rows: NeedRow[] = [];
  if (ctx.features.has('activityLogging')) {
    for (const u of ctx.eventUpdates?.updates ?? []) if (u.state === 'proposed' && !isSnoozed(ctx, 'time_ready_to_log', `update:${u.writeId}`)) rows.push(updateRow(u, ctx, today));
    const lost = (ctx.activity?.entries ?? []).filter((e) => needsRelog(e) && !isSnoozed(ctx, 'time_ready_to_log', `relog:${e.id}`));
    for (const e of lost.sort((a, b) => b.start.localeCompare(a.start) || (a.id < b.id ? -1 : 1))) rows.push(relogRow(e, ctx, today));
  }
  if (ctx.features.has('dealContributions')) {
    for (const m of ctx.missed?.missed ?? []) if (m.status === 'new' && !isSnoozed(ctx, 'dc_suggestion', `missed:${m.id}`)) rows.push(missedRow(m, ctx));
  }
  return annotateBatches(rows);
}
