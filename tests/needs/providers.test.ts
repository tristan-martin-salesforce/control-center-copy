/** Each provider: a fixture → its rows (kind, id, primary verb, the route it runs, what is left out). */
import { describe, expect, it } from 'vitest';
import { DecideNeedRowRequest, NeedKind, NeedRow, type OppRundown } from '@/contract';
import { planNeedDecision } from '@/engines/needs/decide';
import { org62ReviewRows } from '@/engines/needs/providers/org62-review';
import { activityIdOf, oppIdOfDecision } from '@/components/review/correction-derive';
import { dayLabel, timeReviewRows } from '@/engines/needs/providers/time-review';
import { reviewQueue } from '@/engines/needs/review-order';
import { NEED_PROVIDERS } from '@/engines/needs/registry';
import type { NeedsContext } from '@/engines/needs/types';
import { dcSuggestionProvider } from '@/engines/needs/providers/dc';
import { outboxDraftProvider } from '@/engines/needs/providers/outbox';
import { reopenReviewProvider } from '@/engines/needs/providers/reopen';
import { setupStepProvider } from '@/engines/needs/providers/setup';
import { spendAskProvider } from '@/engines/needs/providers/spend';
import { timeNeedCount, timeReadyProvider } from '@/engines/needs/providers/time';
import { lanesOf } from '@/components/time/lanes-derive';
import { NOT_IN_ORG62_FLAG } from '@/engines/activity/org62-check';
import { mappingQuestionProvider, resolutionConfirmProvider, triageGuessProvider } from '@/engines/needs/providers/triage';
import { useCaseCandidateProvider } from '@/engines/needs/providers/use-cases';
import { vdpChangeProvider } from '@/engines/needs/providers/vdp';
import { ctxOf, draft, entry, outbox, triage, triageItem, workItem } from './fixtures';

const primary = (r: NeedRow) => r.verbs.find((v) => v.primary)!;
const valid = (rows: NeedRow[]) => rows.forEach((r) => NeedRow.parse(r));

describe('the registry', () => {
  it('has exactly one provider per kind', () => {
    expect(NEED_PROVIDERS.map((p) => p.kind).sort()).toEqual([...NeedKind.options].sort());
  });
  it('every provider returns nothing on an empty context', () => {
    for (const p of NEED_PROVIDERS) expect(p.run(ctxOf()), p.kind).toEqual([]);
  });
});

describe('triage providers', () => {
  const t = triage([
    triageItem('g1', 'asks_promises'),
    triageItem('m1', 'mappings', { kind: 'mapping', workItem: null, mapping: { id: 'm1', question: 'ACME or Globex?', choices: [{ id: 'c1', label: 'ACME', ref: null }, { id: 'c2', label: 'Globex', ref: null }] } }),
    triageItem('ld', 'looks_done'),
    triageItem('sn', 'still_needed'),
    triageItem('mo', 'missed_opps', { kind: 'missed_opp', workItem: null, missedOpp: { id: 'mo', verdict: 'claim', oppId: 'o9', oppName: 'Renewal', accountName: 'Globex' } }),
    triageItem('cl', 'closed_for_you'),
  ]);
  const ctx = ctxOf({ triage: t });

  it.each([
    ['triage_guess', triageGuessProvider, ['triage_guess:g1', 'triage_guess:mo']],
    ['mapping_question', mappingQuestionProvider, ['mapping_question:m1']],
    ['resolution_confirm', resolutionConfirmProvider, ['resolution_confirm:ld', 'resolution_confirm:sn']],
  ] as const)('%s', (_k, p, ids) => {
    const rows = p.run(ctx);
    valid(rows);
    expect(rows.map((r) => r.id).sort()).toEqual([...ids].sort());
  });

  it('runs Triage’s own routes with Triage’s payloads', () => {
    const g = triageGuessProvider.run(ctx).find((r) => r.id === 'triage_guess:g1')!;
    expect(primary(g).call).toEqual({ route: 'acceptTriage', params: { id: 'g1' }, body: {} });
    expect(g.verbs.find((v) => v.id === 'dismiss')!.call!.body).toEqual({ reason: 'not_mine' });
    expect(g.verbs.find((v) => v.id === 'snooze')!.call!.body).toEqual({ reason: 'later' });
    expect(g.subject).toBe('item:g1');
    const claim = triageGuessProvider.run(ctx).find((r) => r.id === 'triage_guess:mo')!;
    expect(primary(claim)).toMatchObject({ id: 'claim', feature: 'missedOpps' });
    const ld = resolutionConfirmProvider.run(ctx).find((r) => r.id === 'resolution_confirm:ld')!;
    expect(primary(ld).call).toEqual({ route: 'itemAction', params: { id: 'ld', verb: 'confirm-done' }, body: { ifVersion: 3 } });
    const sn = resolutionConfirmProvider.run(ctx).find((r) => r.id === 'resolution_confirm:sn')!;
    expect(sn.verbs.find((v) => v.id === 'close')!.call!.body).toEqual({ ifVersion: 3, resolution: 'not_needed' });
    const m = mappingQuestionProvider.run(ctx)[0]!;
    expect(primary(m)).toMatchObject({ id: 'answer', choices: [{ id: 'c1', label: 'ACME' }, { id: 'c2', label: 'Globex' }] });
  });

  it('a dated guess takes priority@2’s urgency, an undated one the kind’s', () => {
    const dated = triageGuessProvider.run(ctxOf({ triage: triage([triageItem('d', 'asks_promises', { workItem: workItem('d', { due: '2026-11-18T16:00:00.000Z' }) })]) }))[0]!;
    const undated = triageGuessProvider.run(ctx).find((r) => r.id === 'triage_guess:g1')!;
    expect(dated.urgency).toBeGreaterThanOrEqual(0.6);
    expect(dated.groupKey).toBe('today');
    expect(undated.urgency).toBe(0.5);
  });

  it('a Later on the row (a needs:<kind> snooze) hides it until it ends', () => {
    const snoozed = ctxOf({ triage: t, decisions: [{ rule: 'needs:triage_guess', subjectId: 'g1', kind: 'snooze', until: '2026-11-19T17:00:00.000Z', reason: null, label: null, baseline: {}, decidedAt: '2026-11-18T10:00:00.000Z' }] });
    expect(triageGuessProvider.run(snoozed).map((r) => r.id)).toEqual(['triage_guess:mo']);
    const over = ctxOf({ ...snoozed, nowMs: Date.parse('2026-11-20T00:00:00.000Z') });
    expect(triageGuessProvider.run(over)).toHaveLength(2);
  });
});

describe('outbox_draft', () => {
  it('pending and failed messages; Review links to the Outbox, Reject is its reject; sent ones are not needs', () => {
    const rows = outboxDraftProvider.run(ctxOf({ outbox: outbox([draft('d1', 'pending_approval'), draft('d2', 'failed'), draft('d3', 'sent'), draft('d4', 'scheduled')]) }));
    valid(rows);
    expect(rows.map((r) => r.id)).toEqual(['outbox_draft:d1', 'outbox_draft:d2']);
    expect(primary(rows[0]!)).toMatchObject({ id: 'review', call: null, href: '/outbox?draft=d1' });
    expect(rows[0]!.verbs.find((v) => v.id === 'reject')!.call).toEqual({ route: 'rejectDraft', params: { id: 'd1' }, body: { ifVersion: 2 } });
    expect(rows[1]!.urgency).toBeGreaterThan(rows[0]!.urgency);
  });
});

describe('time_ready_to_log', () => {
  it('unlogged time is one row: what needs a fix, what is ready, canvases waiting', () => {
    const activity = { entries: [entry('e1'), entry('e2', { oppId: null }), entry('e3', { status: 'needs_input' }), entry('e4', { canvasDraftId: 'dr' }), entry('e5', { status: 'logged' }), entry('e6', { internal: true, oppId: null, status: 'proposed' })] } as unknown as NeedsContext['activity'];
    const rows = timeReadyProvider.run(ctxOf({ activity }));
    valid(rows);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'time_ready_to_log:activity', groupKey: 'admin', why: '2 rows need a fix · 1 ready' });
    expect(primary(rows[0]!)).toMatchObject({ href: '/activity?view=needs', call: null });
  });
  it('C1: the same lanes as Activity: an Internal row is never a fix, a row Org62 lacks is said apart', () => {
    const activity = { entries: [entry('e1'), entry('e2', { oppId: null }), entry('e7', { internal: true, oppId: null, status: 'needs_input' }), entry('e8', { status: 'synced_to_canvas', canvasDraftId: 'b2', issues: [NOT_IN_ORG62_FLAG] })] } as unknown as NeedsContext['activity'];
    const rows = timeReadyProvider.run(ctxOf({ activity }));
    expect(rows[0]!.why).toBe('1 row need a fix · 1 not found in Org62 · 1 ready');
  });
  it('R3-8: ready is lane 2 (Settings ▸ approve complete takes complete proposed rows); nothing says "to approve"', () => {
    const activity = { entries: [entry('e1'), entry('e1b', { status: 'proposed' })] } as unknown as NeedsContext['activity'];
    expect(timeReadyProvider.run(ctxOf({ activity }))[0]!.why).toBe('2 ready');
    expect(timeReadyProvider.run(ctxOf({ activity, approveComplete: false }))[0]!.why).toBe('1 ready');
  });
  it('C6 / R3-8: lane 3 batches from the needs context: "N not found in Org62" and the open batches "in Sending", never "canvas"', () => {
    const activity = { entries: [entry('e1'), entry('e8', { status: 'synced_to_canvas', issues: [NOT_IN_ORG62_FLAG] }), entry('e9', { status: 'synced_to_canvas', issues: [NOT_IN_ORG62_FLAG] })] } as unknown as NeedsContext['activity'];
    const canvases = [
      { draftId: 'b1', state: 'pending', createdAt: '2026-11-05T10:00:00.000Z', maybeCreated: false },
      { draftId: 'b2', state: 'retry', createdAt: '2026-11-04T10:00:00.000Z', maybeCreated: false },
      { draftId: 'b3', state: 'applied', createdAt: '2026-11-03T10:00:00.000Z', maybeCreated: false },
    ] as NeedsContext['canvases'];
    const [row] = timeReadyProvider.run(ctxOf({ activity, canvases }));
    expect(row!.why).toBe('2 not found in Org62 · 1 ready · 3 batches in Sending · 1 batch failed');
    expect(row!.why).not.toMatch(/canvas/i);
    expect(primary(row!)).toMatchObject({ label: 'Fix rows', href: '/activity#time-runs' });
    // only a batch waiting: the row says Apply and lands on lane 3
    const [only] = timeReadyProvider.run(ctxOf({ activity: { entries: [] } as unknown as NeedsContext['activity'], canvases: [canvases![0]!] }));
    expect(only!.title).toBe('Apply the logging batch');
    expect(primary(only!)).toMatchObject({ label: 'Apply', href: '/activity#time-runs' });
  });
  it('C7: the row counts what Activity badges, lanesOf: fix rows + not found + failed batches (never ready, suggested or internal)', () => {
    const entries = [entry('e1'), entry('e1b', { status: 'proposed' }), entry('e2', { oppId: null }), entry('e3', { status: 'needs_input' }), entry('e7', { internal: true, oppId: null, status: 'needs_input' }), entry('e8', { status: 'synced_to_canvas', canvasDraftId: 'b2', issues: [NOT_IN_ORG62_FLAG] })].map((e) => ({ start: '2026-11-17T17:00:00.000Z', userLockedFields: [], issues: [] as string[], sources: [], ...e }));
    const canvases = [{ draftId: 'b2', state: 'retry', createdAt: '2026-11-04T10:00:00.000Z', maybeCreated: false }] as NeedsContext['canvases'];
    const [row] = timeReadyProvider.run(ctxOf({ activity: { entries } as unknown as NeedsContext['activity'], canvases }));
    // Activity's Needs you groups for these rows (path-derive needsYou, by hand: no hub import here, ENG-5)
    const needsOf = (es: typeof entries) => ({ groups: [{ kind: 'opp', rows: [es[2]] }, { kind: 'check', rows: [es[3], es[4]] }, { kind: 'org62', rows: [es[5]] }] }) as never;
    const lanes = lanesOf({ path: { needs: needsOf(entries), readyIds: [], internal: { rows: [], ids: [], hours: 0 } }, rows: entries as never, canvases: canvases as never });
    expect(lanes.badge).toBe(4);
    expect(row!.title).toBe(`${lanes.badge} to fix in Activity (3 h)`);
    expect(timeNeedCount({ fix: lanes.fix.rows, notFound: lanes.sending.notFound, failedBatches: lanes.sending.failedBatches })).toBe(lanes.badge);
  });
  it('nothing live and no canvas: no row', () => {
    expect(timeReadyProvider.run(ctxOf({ activity: { entries: [] } }))).toEqual([]);
  });
});

describe('dc_suggestion', () => {
  const s = (id: string, over: Record<string, unknown> = {}) => ({ id, oppId: `o-${id}`, oppName: `Opp ${id}`, accountId: 'a1', accountName: 'ACME', amount: 250000, groupSize: 1, sharePercent: 100, splitPercent: 100, preTicked: true, state: 'new', reasons: [{ code: 'team', text: 'On the opp team' }], evidence: [{ label: 'Meeting', url: null, at: '2026-11-10T10:00:00.000Z' }], ...over });
  it('new suggestions only; Claim is the existing decide; a split question asks for the split first', () => {
    const dc = { enabled: true, suggestions: [s('a'), s('b', { splitPercent: null }), s('c', { state: 'accepted' })] } as unknown as NeedsContext['dc'];
    const rows = dcSuggestionProvider.run(ctxOf({ dc }));
    valid(rows);
    expect(rows.map((r) => r.id)).toEqual(['dc_suggestion:a', 'dc_suggestion:b']);
    expect(primary(rows[0]!).call).toEqual({ route: 'decideDcSuggestion', params: { id: 'a' }, body: { decision: 'accept' } });
    expect(primary(rows[1]!)).toMatchObject({ id: 'edit', call: null });
  });
  it('a persona that does not claim DCs gets none', () => {
    expect(dcSuggestionProvider.run(ctxOf({ dc: { enabled: false, suggestions: [s('a')] } as unknown as NeedsContext['dc'] }))).toEqual([]);
  });
});

describe('spend_ask', () => {
  it('one row per raised hand, with Health’s three answers', () => {
    const rows = spendAskProvider.run(ctxOf({ health: { spendAsks: [{ holdId: 'h1', scope: 'scan_run', question: 'This scan has used $0.05 of its $0.04 estimate; allow $0.02 more?', spentUsd: 0.05, heldUsd: 0.04, moreUsd: 0.02, askedAt: '2026-11-18T16:50:00.000Z' }] } }));
    valid(rows);
    expect(rows[0]!.verbs.map((v) => [v.id, v.call?.body])).toEqual([
      ['allow', { answer: 'approve', usd: 0.02 }],
      ['allow_today', { answer: 'today' }],
      ['stop', { answer: 'deny' }],
    ]);
    expect(rows[0]!.urgency).toBe(0.9);
  });
});

describe('setup_step', () => {
  it('dependencies you act on, never offline or unknown; Getting started steps to do', () => {
    const dep = (id: string, state: string) => ({ id, label: id, why: 'w', state, nextStep: 'Sign in', lastChecked: null });
    const rows = setupStepProvider.run(
      ctxOf({
        health: { setup: { dependencies: [dep('vdp', 'signed_out'), dep('slack', 'offline'), dep('org62', 'unknown'), dep('db', 'ok')] } } as unknown as NeedsContext['health'],
        guide: { dismissed: false, items: [{ id: 'sources', kind: 'action', title: 'Connect', detail: 'd', state: 'todo', href: '/health' }, { id: 'draft', kind: 'action', title: 'Approve a draft', detail: 'd', state: 'todo', href: '/outbox' }, { id: 'batch', kind: 'action', title: 'Log', detail: 'd', state: 'done', href: '/activity' }] } as unknown as NeedsContext['guide'],
      }),
    );
    valid(rows);
    expect(rows.map((r) => r.id)).toEqual(['setup_step:dep:vdp', 'setup_step:guide:draft']);
    expect(primary(rows[0]!).href).toBe('/health?tab=setup#setup-vdp');
  });
});

describe('reopen_review', () => {
  it('reopened after you last looked; seen or closed ones are not', () => {
    const items = {
      items: [
        workItem('r1', { reopened: { reason: 'Dana replied', at: '2026-11-18T12:00:00.000Z' } }),
        workItem('r2', { reopened: { reason: 'x', at: '2026-11-18T12:00:00.000Z' }, seenAt: '2026-11-18T13:00:00.000Z' }),
        workItem('r3', { reopened: { reason: 'x', at: '2026-11-18T12:00:00.000Z' }, state: 'done' }),
        workItem('r4'),
      ],
    } as unknown as NeedsContext['items'];
    const rows = reopenReviewProvider.run(ctxOf({ items }));
    valid(rows);
    expect(rows.map((r) => r.id)).toEqual(['reopen_review:r1']);
    expect(rows[0]!.verbs.map((v) => v.call?.route ?? v.href)).toEqual(['/work/r1', 'markItemSeen', 'itemAction']);
  });
});

describe('vdp_change', () => {
  it('open VDPs and open not-in-VDP rows (the set vdpNeedYouCount counts); Review opens Activity ▸ VDP', () => {
    const vdp = {
      vdps: [
        { vdpSlug: 'acme', companyName: 'ACME', accountId: 'a1', opportunityId: null, opportunityName: null, url: null, lastActivityAt: null, steps: [{ title: 'Add the AE', state: 'todo' }], status: { state: 'open', open: 2, appCanFix: 1 } },
        { vdpSlug: 'done', companyName: 'Done Co', accountId: null, opportunityId: null, url: null, lastActivityAt: null, steps: [], status: { state: 'done', open: 0, appCanFix: 0 } },
      ],
      notInVdp: [{ key: 'account:a2', accountId: 'a2', title: 'Globex has no VDP', step: { title: 'Create the VDP' }, children: [], status: { state: 'open' } }],
    } as unknown as NeedsContext['vdp'];
    const rows = vdpChangeProvider.run(ctxOf({ vdp }));
    valid(rows);
    expect(rows.map((r) => r.id)).toEqual(['vdp_change:vdp:acme', 'vdp_change:new:account:a2']);
    expect(primary(rows[0]!)).toMatchObject({ href: '/activity?view=vdp', call: null, feature: 'vdp' });
  });
});

describe('use_case_candidate', () => {
  const c = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `UC ${id}`, problem: 'Slow service', status: 'suggested', accountId: 'a1', accountName: 'ACME', oppId: 'o1', oppName: 'Expansion', confidence: 0.9, needsPick: false, evidence: [{ label: 'Gemini notes', url: 'https://docs.example/n', at: '2026-11-15T10:00:00.000Z' }], ...over });
  it('waiting candidates; Add is the existing decide; an unsure opp asks for the pick first', () => {
    const useCases = { enabled: true, candidates: [c('a'), c('b', { needsPick: true }), c('c', { status: 'landed' })] } as unknown as NeedsContext['useCases'];
    const rows = useCaseCandidateProvider.run(ctxOf({ useCases }));
    valid(rows);
    expect(rows.map((r) => r.id)).toEqual(['use_case_candidate:a', 'use_case_candidate:b']);
    expect(primary(rows[0]!).call).toEqual({ route: 'decideUseCaseCandidate', params: { id: 'a' }, body: { decision: 'accept' } });
    expect(primary(rows[1]!)).toMatchObject({ id: 'edit', call: null });
  });
});

// ---- Daily Review (D-104) ----
const NOW = '2026-11-18T17:00:00.000Z';
describe('time review rows (one per activity row that needs an answer)', () => {
  const sug = (oppId: string, confidence: number, kind: 'opp' | 'internal' = 'opp') => ({ kind, oppId, oppName: `Opp ${oppId}`, accountName: 'ACME', taskType: null, confidence, reason: `reason ${oppId}`, basis: 'rules', at: null });
  const e = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    version: 4,
    status: 'proposed',
    oppId: null,
    oppName: null,
    accountName: 'ACME',
    accountId: null,
    meetingType: 'CF',
    taskType: 'Demo',
    internal: false,
    durationH: 1.5,
    date: '2026-11-17',
    start: '2026-11-17T17:00:00.000Z',
    end: '2026-11-17T18:30:00.000Z',
    description: 'ACME weekly sync',
    logNote: null,
    why: 'external meeting, no keyword',
    issues: ['needs opp'],
    sources: [{ kind: 'calendar', label: 'Calendar · ACME weekly sync', url: 'https://cal.example/1' }, { kind: 'gemini', label: 'Gemini notes', url: 'https://docs.example/n' }],
    suggestion: null,
    suggestions: [],
    dismissSource: null,
    canvasDraftId: undefined,
    ...over,
  });
  const run = (entries: unknown[], over: Partial<NeedsContext> = {}) => timeReviewRows(ctxOf({ activity: { entries } as unknown as NeedsContext['activity'], ...over }));
  const rundown = (opps: Array<Record<string, unknown>>) => ({ entryId: null, needsAsk: true, opps: opps.map((o) => ({ accountId: 'acc1', accountName: 'ACME', oppId: 'x', name: 'x', stage: null, closeDate: null, amount: null, isMine: true, myDc: false, coveredAe: null, meetings4w: 0, slack4w: 0, hours4w: 0, lastTouchAt: null, confidence: 0.4, why: null, ...o })) }) as unknown as OppRundown;

  it('asks which opp, with the duration as read-only context, a clipped note and the engine’s pick as the suggestion', () => {
    const [r] = run([e('e1', { suggestion: sug('o1', 0.9), suggestions: [sug('o1', 0.9), sug('o2', 0.5)], logNote: 'Walked the roadmap. '.repeat(20) })]);
    NeedRow.parse(r);
    expect(r).toMatchObject({ id: 'time_ready_to_log:e1', question: 'Which opp is the 1.5 h on Tue 17 Nov for?', reviewScope: 'time', estimateSec: 20, suggestion: { label: 'Opp o1', confidence: 'sure' } });
    expect(r!.suggestion!.why).toContain('Task type follows the opp: Demo · CF');
    expect(r!.evidence![0]).toMatchObject({ label: 'Duration', detail: '1.5 h on Tue 17 Nov' });
    expect(r!.evidence!.map((x) => x.kind)).toEqual(['calendar', 'calendar', 'note', 'note']);
    expect(r!.evidence!.find((x) => x.label === 'Note')!.detail!.length).toBeLessThanOrEqual(160);
    expect(r!.evidence!.length).toBeLessThanOrEqual(6);
    expect(r!.verbs.find((v) => v.primary)).toMatchObject({ id: 'accept', call: { route: 'patchActivity', params: { id: 'e1' }, body: { ifVersion: 4, patch: { oppId: 'o1' } } }, undoable: true });
    expect(r!.choices!.map((c) => c.id)).toEqual(['opp:o2']);
  });

  it('the Review UI reads the opp and the activity id out of the engine’s own payload (accept, a pick, Internal)', () => {
    const [r] = run([e('e1', { suggestion: sug('o1', 0.9), suggestions: [sug('o1', 0.9), sug('o2', 0.5)] })]);
    expect(activityIdOf(r!)).toBe('e1');
    expect(oppIdOfDecision(r!)).toBe('o1');
    expect(oppIdOfDecision(r!, 'opp:o2')).toBe('o2');
    expect(oppIdOfDecision(r!, 'internal')).toBeNull();
  });

  it('a customer meeting no single opp settles: the account’s most active open opp, two alternates with last activity', () => {
    const ru = rundown([
      { oppId: 'o1', name: 'Quiet renewal', hours4w: 0, lastTouchAt: '2026-10-01T00:00:00.000Z' },
      { oppId: 'o2', name: 'Busy expansion', hours4w: 6, meetings4w: 3, lastTouchAt: '2026-11-16T00:00:00.000Z' },
      { oppId: 'o3', name: 'Pilot', hours4w: 2, meetings4w: 1, lastTouchAt: '2026-11-13T00:00:00.000Z' },
      { oppId: 'o4', name: 'Old', hours4w: 0, lastTouchAt: null },
    ]);
    const [r] = run([e('e1', { suggestion: sug('o1', 0.4), suggestions: [sug('o1', 0.4)] })], { rundowns: { e1: ru } });
    expect(r!.suggestion).toMatchObject({ label: 'Busy expansion' });
    expect(r!.suggestion!.why).toContain('last activity 2 d ago');
    // CF: no Internal choice, so up to three alternates are the next opps by activity
    expect(r!.choices!.map((c) => c.id)).toEqual(['opp:o3', 'opp:o1', 'opp:o4']);
    expect(r!.choices![0]!.detail).toBe('ACME · last activity 5 d ago');
    expect(r!.verbs.find((v) => v.primary)!.call!.body).toMatchObject({ patch: { oppId: 'o2' } });
  });

  it('a non-customer-facing row offers Internal as its third alternate', () => {
    const ru = rundown([{ oppId: 'o1', name: 'A', hours4w: 3 }, { oppId: 'o2', name: 'B', hours4w: 2 }, { oppId: 'o3', name: 'C', hours4w: 1 }]);
    const [r] = run([e('e1', { meetingType: 'CR' })], { rundowns: { e1: ru } });
    expect(r!.choices!.map((c) => c.id)).toEqual(['opp:o2', 'opp:o3', 'internal']);
    expect(r!.choices![2]).toMatchObject({ verb: 'accept', input: { patch: { internal: true } } });
  });

  it('picking an alternate is one patchActivity through the same verb (choiceId); an unknown choice is refused', () => {
    const [r] = run([e('e1', { status: 'needs_input', taskType: 'Demo', suggestion: sug('o1', 0.9), suggestions: [sug('o1', 0.9), sug('o2', 0.5)] })]);
    const picked = planNeedDecision(r!, DecideNeedRowRequest.parse({ verb: 'accept', choiceId: 'opp:o2' }));
    expect(picked).toMatchObject({ ok: true, plan: { route: 'patchActivity', input: { params: { id: 'e1' }, body: { ifVersion: 4, patch: { oppId: 'o2', status: 'approved' } } } } });
    expect(planNeedDecision(r!, { verb: 'accept', choiceId: 'opp:nope' })).toMatchObject({ ok: false, code: 'validation' });
    // without a choice the primary verb runs as it always did
    expect(planNeedDecision(r!, { verb: 'accept' })).toMatchObject({ ok: true, plan: { input: { body: { patch: { oppId: 'o1' } } } } });
  });

  it('tiers: this week 2, last week 0 (overdue), older 3, and an opp that unlocks a DC 1', () => {
    const rows = run(
      [e('now', { date: '2026-11-18', suggestion: sug('o1', 0.9), suggestions: [sug('o1', 0.9)] }), e('last', { date: '2026-11-12' }), e('old', { date: '2026-10-20' }), e('dc', { date: '2026-10-21', suggestion: sug('oD', 0.9), suggestions: [sug('oD', 0.9)] })],
      { dc: { enabled: true, suggestions: [{ state: 'new', oppId: 'oD' }] } as unknown as NeedsContext['dc'] },
    );
    const tier = Object.fromEntries(rows.map((r) => [r.id.split(':')[1], r.reviewTier]));
    expect(tier).toEqual({ now: 2, last: 0, old: 3, dc: 1 });
    expect(reviewQueue(rows, 'time').map((r) => r.id.split(':')[1])).toEqual(['last', 'dc', 'now', 'old']);
  });

  it('rows of one series and account share a key and say why; a snoozed row, internal work and a persona without logging give none', () => {
    const series = { kind: 'series', key: 'weekly-sync', label: 'ACME weekly sync' };
    const rows = run([e('s1', { dismissSource: series, suggestion: sug('o1', 0.9), suggestions: [sug('o1', 0.9)] }), e('s2', { dismissSource: series, suggestion: sug('o1', 0.9), suggestions: [sug('o1', 0.9)] }), e('x', { internal: true, status: 'proposed' })]);
    expect(rows.map((r) => [r.id, r.batchKey, r.batchWhy])).toEqual([
      ['time_ready_to_log:s1', 'time_ready_to_log|ACME|series:weekly-sync|o1', 'same recurring series'],
      ['time_ready_to_log:s2', 'time_ready_to_log|ACME|series:weekly-sync|o1', 'same recurring series'],
    ]);
    const decisions = [{ rule: 'needs:time_ready_to_log', subjectId: 's1', kind: 'snooze', until: '2026-11-30T00:00:00.000Z', reason: null, label: null, baseline: {}, decidedAt: NOW }] as NeedsContext['decisions'];
    expect(run([e('s1'), e('s2')], { decisions }).map((r) => r.id)).toEqual(['time_ready_to_log:s2']);
    expect(timeReviewRows(ctxOf({ features: new Set(['vdp']), activity: { entries: [e('s1')] } as unknown as NeedsContext['activity'] }))).toEqual([]);
  });

  it('a held row that already has its opp asks for approval, and Approve is a patch to Approved', () => {
    const [r] = run([e('h1', { status: 'needs_input', oppId: 'o9', oppName: 'Held opp', issues: ['check the hours'] })]);
    NeedRow.parse(r);
    expect(r).toMatchObject({ question: 'Approve the 1.5 h on Tue 17 Nov for Held opp?', suggestion: { label: 'Held opp' }, choices: [] });
    expect(r!.verbs.find((v) => v.primary)!.call!.body).toEqual({ ifVersion: 4, patch: { status: 'approved' } });
  });

  it('dayLabel', () => {
    expect(dayLabel('2026-11-24')).toBe('Tue 24 Nov');
  });
});


describe('the Org62 lane of the Daily Review (Phase 2)', () => {
  const upd = (writeId: string, over: Record<string, unknown> = {}) => ({ writeId, activityEntryId: 'e1', org62EventId: '00U000000000001AAA', label: 'ACME weekly sync', date: '2026-11-17', field: 'Duration__c', fieldLabel: 'Duration', from: '2 h', to: '3 h', summary: 'update · Duration 2 h → 3 h', reason: 're-derived: hands-on 2 h → 3 h', state: 'proposed', createdAt: '2026-11-17T20:00:00.000Z', ...over });
  const lost = (id: string, over: Record<string, unknown> = {}) => ({
    id, version: 7, status: 'synced_to_canvas', oppId: 'o1', oppName: 'ACME Data 360', accountName: 'ACME', accountId: null, internal: false, durationH: 1.5, date: '2026-11-12', start: '2026-11-12T17:00:00.000Z', end: '2026-11-12T18:30:00.000Z', loggedAt: null,
    description: 'ACME workshop', logNote: null, taskType: 'Demo', issues: [NOT_IN_ORG62_FLAG], sources: [{ kind: 'calendar', label: 'Calendar · ACME workshop', url: 'https://cal.example/9' }], ...over,
  });
  const missed = (id: string, over: Record<string, unknown> = {}) => ({ id, verdict: 'claim', oppId: 'o5', oppName: 'Globex Agentforce', accountName: 'Globex', amount: 250000, stage: 'Proposal', closeDate: '2026-12-15', evidence: ['D360 product line', 'Activity 3w ago'], otherDcs: [], status: 'new', dismissReason: null, claimedWorkItemId: null, dcRequestId: null, foundAt: '2026-11-16T00:00:00.000Z', ...over });
  const run = (over: Partial<NeedsContext> = {}) => org62ReviewRows(ctxOf({ eventUpdates: { updates: [upd('w1')] } as unknown as NeedsContext['eventUpdates'], activity: { entries: [lost('r1')] } as unknown as NeedsContext['activity'], missed: { missed: [missed('m1')] } as unknown as NeedsContext['missed'], ...over }));

  it('one row per correction, per row Org62 lacks and per missed opp: contract-valid, scope org62, told apart by reviewKind', () => {
    const rows = run();
    valid(rows);
    expect(rows.map((r) => [r.id, r.kind, r.reviewKind, r.reviewScope])).toEqual([
      ['time_ready_to_log:update:w1', 'time_ready_to_log', 'event_correction', 'org62'],
      ['time_ready_to_log:relog:r1', 'time_ready_to_log', 'not_in_org62', 'org62'],
      ['dc_suggestion:missed:m1', 'dc_suggestion', 'missed_opp', 'org62'],
    ]);
    for (const r of rows) {
      expect(r.verbs.filter((v) => v.primary), r.id).toHaveLength(1);
      expect(r.question && r.evidence?.length && r.suggestion && r.batchKey && r.estimateSec && r.reviewTier !== undefined, r.id).toBeTruthy();
      expect(r.evidence!.length).toBeLessThanOrEqual(6);
    }
    expect(reviewQueue(rows, 'org62')).toHaveLength(3);
    expect(reviewQueue(rows, 'time')).toHaveLength(0);
  });

  it('a correction: Approve and Dismiss are patchEventUpdate on the write id (local; it rides the next canvas)', () => {
    const r = run().find((x) => x.reviewKind === 'event_correction')!;
    expect(r.question).toBe('Change duration on "ACME weekly sync" (Tue 17 Nov) in Org62 from 2 h to 3 h?');
    expect(primary(r).call).toEqual({ route: 'patchEventUpdate', params: { id: 'w1' }, body: { action: 'approve' } });
    expect(planNeedDecision(r, { verb: 'dismiss' })).toMatchObject({ ok: true, plan: { route: 'patchEventUpdate', input: { body: { action: 'dismiss' } } } });
    expect(run({ eventUpdates: { updates: [upd('w2', { state: 'approved' }), upd('w3', { state: 'dismissed' })] } as unknown as NeedsContext['eventUpdates'] }).filter((x) => x.reviewKind === 'event_correction')).toEqual([]);
  });

  it('a row Org62 lacks: Log again and Leave out are resolveActivity with the row version; a deleted Event is the less sure', () => {
    const rows = run({ activity: { entries: [lost('r1'), lost('r2', { status: 'verify_failed', issues: ['Deleted in Org62'] }), lost('ok', { status: 'logged', issues: [] })] } as unknown as NeedsContext['activity'] }).filter((x) => x.reviewKind === 'not_in_org62');
    expect(rows.map((r) => r.id)).toEqual(['time_ready_to_log:relog:r1', 'time_ready_to_log:relog:r2']);
    expect(primary(rows[0]!)).toMatchObject({ id: 'accept', label: 'Log again', undoable: true, call: { route: 'resolveActivity', params: { id: 'r1' }, body: { ifVersion: 7, action: 'log_again' } } });
    expect(planNeedDecision(rows[0]!, { verb: 'dismiss' })).toMatchObject({ ok: true, plan: { route: 'resolveActivity', input: { body: { ifVersion: 7, action: 'leave_out' } } } });
    expect(rows.map((r) => r.suggestion!.confidence)).toEqual(['likely', 'unsure']);
  });

  it('a missed opp: Claim is claimMissed; Dismiss takes a reason from its alternates; an ambiguous one asks to check first', () => {
    const [r, c] = run({ missed: { missed: [missed('m1'), missed('m2', { verdict: 'check' }), missed('m3', { status: 'dismissed' })] } as unknown as NeedsContext['missed'] }).filter((x) => x.reviewKind === 'missed_opp');
    expect(primary(r!)).toMatchObject({ id: 'claim', undoable: true, call: { route: 'claimMissed', params: { id: 'm1' }, body: {} } });
    expect(r).toMatchObject({ reviewTier: 1, question: 'Claim a DC on Globex Agentforce (Globex)?' });
    const small = r!.choices!.find((x) => x.id === 'dismiss:small')!;
    expect(planNeedDecision(r!, { verb: 'dismiss', choiceId: small.id })).toMatchObject({ ok: true, plan: { route: 'dismissMissed', input: { params: { id: 'm1' }, body: { reason: 'Too small to claim' } } } });
    expect(planNeedDecision(r!, { verb: 'dismiss' })).toMatchObject({ plan: { input: { body: { reason: 'Not my deal' } } } });
    expect(primary(c!).id).toBe('dismiss');
    expect(c).toMatchObject({ reviewTier: 2, suggestion: { label: 'Check first', confidence: 'unsure' } });
  });

  it('Later hides a row (the same snooze as every row); a persona without logging or DCs gets none of that lane', () => {
    const decisions = [{ rule: 'needs:time_ready_to_log', subjectId: 'relog:r1', kind: 'snooze', until: '2026-11-30T00:00:00.000Z', reason: null, label: null, baseline: {}, decidedAt: NOW }] as NeedsContext['decisions'];
    expect(run({ decisions }).map((r) => r.id)).not.toContain('time_ready_to_log:relog:r1');
    expect(run().find((r) => r.reviewKind === 'not_in_org62')!.verbs.find((v) => v.id === 'snooze')!.call!.body).toMatchObject({ rule: 'needs:time_ready_to_log', subjectIds: ['relog:r1'], kind: 'snooze' });
    expect(run({ features: new Set(['vdp']) })).toEqual([]);
    expect(run({ features: new Set(['activityLogging']) }).map((r) => r.reviewKind)).toEqual(['event_correction', 'not_in_org62']);
    expect(org62ReviewRows(ctxOf())).toEqual([]);
  });

  it('the standing queue never carries them (they are rows of a review only)', () => {
    for (const p of NEED_PROVIDERS) expect(p.run(ctxOf({ eventUpdates: { updates: [upd('w1')] } as unknown as NeedsContext['eventUpdates'], missed: { missed: [missed('m1')] } as unknown as NeedsContext['missed'] })).filter((r) => r.reviewKind), p.kind).toEqual([]);
  });

  it('time rows without a series batch by the meeting’s attendee domain', () => {
    const base = { id: 'a', version: 1, status: 'proposed', oppId: null, oppName: null, accountName: 'ACME', accountId: null, meetingType: 'CF', taskType: 'Demo', internal: false, durationH: 1, date: '2026-11-17', start: '2026-11-17T17:00:00.000Z', end: '2026-11-17T18:00:00.000Z', description: 'ACME sync', logNote: null, why: null, issues: ['needs opp'], sources: [], suggestion: null, suggestions: [], dismissSource: null, canvasDraftId: undefined, attendeeDomains: ['acme.example'] };
    const rows = timeReviewRows(ctxOf({ activity: { entries: [base, { ...base, id: 'b', start: '2026-11-17T19:00:00.000Z' }] } as unknown as NeedsContext['activity'] }));
    expect(rows.map((r) => [r.batchKey, r.batchWhy])).toEqual([
      ['time_ready_to_log|ACME|domain:acme.example|none', 'same attendee domain'],
      ['time_ready_to_log|ACME|domain:acme.example|none', 'same attendee domain'],
    ]);
  });
});
