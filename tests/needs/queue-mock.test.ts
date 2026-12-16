/**
 * The queue on the mock DataSource: the contract, decide (dispatch through the existing route, audited, Undo brings
 * the row back: NQ-01), a navigation verb refused, a failing read (NQ-02), and the one count: the sidebar's number is
 * the queue's total (NQ-05).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NeedsPayload, NeedsQuery, routes, type RouteDef } from '@/contract';
import { needsCount } from '@/engines/needs/count';
import { needsCount as reexported } from '@/engines/activity/needs-count';
import { navCount } from '@/components/shell/Sidebar';
import { NAV_GROUPS } from '@/components/shell/nav';
import { ACTIVITY_KINDS, reviewableNeeds, rowsOfKinds, withoutNeed } from '@/components/needs/model';
import { needsAdapter } from '@/components/needs/NeedsReview';
import { createMockDataSource, type MockDataSource } from '@/server/datasource/mock';

let ds: MockDataSource | null = null;
afterEach(() => {
  ds?.dispose?.();
  ds = null;
});
const make = () => (ds = createMockDataSource({ autoplay: false, delays: { enrichMs: 1e8, stepMs: 5, chatTokenMs: 0, verifyMs: 1e8, reevalMs: 1e8 } }));
const list = async (d: MockDataSource) => NeedsPayload.parse(await d.listNeeds({} as never));

describe('the routes', () => {
  it('GET /needs reads; POST /needs/:id/decide is deny for the Assistant and never sends', () => {
    expect(routes.listNeeds).toMatchObject({ method: 'GET', path: '/needs', assistant: 'read' });
    expect(routes.decideNeedRow).toMatchObject({ method: 'POST', path: '/needs/:id/decide', assistant: 'deny' });
    expect((routes.decideNeedRow as RouteDef).undoable).toBeUndefined();
  });
});

describe('GET /needs on the mock', () => {
  it('validates, one row per fact, total = rows = Σ byKind', async () => {
    const q = await list(make());
    expect(q.total).toBe(q.rows.length);
    expect(Object.values(q.byKind).reduce((a, b) => a + b, 0)).toBe(q.total);
    expect(new Set(q.rows.map((r) => r.id)).size).toBe(q.rows.length);
    expect(q.byKind.time_ready_to_log).toBeLessThanOrEqual(1);
    expect(q.partial).toEqual([]);
    for (const r of q.rows) expect(r.verbs.filter((v) => v.primary), r.id).toHaveLength(1);
  });

  it('the sidebar count is the queue’s total (and Activity’s slice is part of it)', async () => {
    const q = await list(make());
    const home = NAV_GROUPS[0]!.items.find((i) => i.href === '/')!;
    expect(home.count).toBe('needs');
    expect(navCount(undefined, home.count, needsCount(q))).toBe(q.total);
    expect(reexported(q)).toBe(q.total);
    expect(rowsOfKinds(q.rows, ACTIVITY_KINDS)!.length).toBeLessThanOrEqual(q.total);
  });

  it('a read that fails costs its rows only, and logs (NQ-02)', async () => {
    const d = make();
    const before = await list(d);
    vi.spyOn(d, 'getTriage').mockRejectedValue(new Error('down'));
    const q = await list(d);
    expect(q.partial).toEqual(expect.arrayContaining(['triage_guess', 'mapping_question', 'resolution_confirm']));
    expect(q.rows.some((r) => r.kind === 'triage_guess')).toBe(false);
    expect(q.byKind.outbox_draft).toBe(before.byKind.outbox_draft);
  });
});

describe('POST /needs/:id/decide on the mock', () => {
  it('runs the row’s route (audited), the row leaves, Undo brings it back (NQ-01)', async () => {
    const d = make();
    const q = await list(d);
    const r = q.rows.find((x) => x.kind === 'triage_guess' && x.verbs.find((v) => v.primary)?.id === 'accept')!;
    expect(r).toBeTruthy();
    const accept = vi.spyOn(d, 'acceptTriage');
    const res = await d.decideNeedRow({ params: { id: r.id }, body: { verb: 'accept' } } as never);
    expect(accept).toHaveBeenCalledWith({ params: { id: r.id.split(':')[1] }, body: {} });
    expect(res.auditId).toBeTruthy();
    expect(res.entity).toMatchObject({ verb: 'accept', route: 'acceptTriage', undoable: true });
    const after = await list(d);
    expect(after.rows.some((x) => x.id === r.id)).toBe(false);
    expect(after.total).toBe(q.total - 1);
    await d.undoAudit({ params: { id: res.auditId! }, body: {} } as never);
    expect((await list(d)).rows.some((x) => x.id === r.id)).toBe(true);
  });

  it('Later on a kind without its own snooze is the existing needs decision; Undo clears it', async () => {
    const d = make();
    const r = (await list(d)).rows.find((x) => x.kind === 'time_ready_to_log')!;
    const res = await d.decideNeedRow({ params: { id: r.id }, body: { verb: 'snooze' } } as never);
    expect(res.entity.route).toBe('decideNeed');
    expect((await list(d)).byKind.time_ready_to_log).toBe(0);
    await d.undoAudit({ params: { id: res.auditId! }, body: {} } as never);
    expect((await list(d)).byKind.time_ready_to_log).toBe(1);
  });

  it('refuses a navigation verb and a row that is gone', async () => {
    const d = make();
    const r = (await list(d)).rows.find((x) => x.kind === 'outbox_draft')!;
    await expect(d.decideNeedRow({ params: { id: r.id }, body: { verb: 'review' } } as never)).rejects.toMatchObject({ code: 'validation' });
    await expect(d.decideNeedRow({ params: { id: 'triage_guess:nope' }, body: { verb: 'accept' } } as never)).rejects.toMatchObject({ code: 'not_found' });
  });
});

describe('the client model', () => {
  it('a decided row leaves the cached queue at once (optimistic), counts with it', async () => {
    const q = await list(make());
    const r = q.rows[0]!;
    const next = withoutNeed(q, r.id);
    expect(next.total).toBe(q.total - 1);
    expect(next.byKind[r.kind]).toBe((q.byKind[r.kind] ?? 0) - 1);
    expect(withoutNeed(next, r.id)).toBe(next);
  });

  it('drain mode walks rows decided here; its Undo reverts exactly the batch', async () => {
    const q = await list(make());
    const rows = reviewableNeeds(q.rows);
    expect(rows.every((r) => r.verbs.find((v) => v.primary)?.call)).toBe(true);
    const audits = new Map<string, string>();
    const decide = vi.fn(async () => ({ auditId: 'au1' }));
    const undo = vi.fn(async () => ({}));
    const a = needsAdapter({ decide, undoAudit: undo, refetch: () => undefined }, audits);
    await a.approve(rows[0]!);
    expect(decide).toHaveBeenCalledWith(rows[0], rows[0]!.verbs.find((v) => v.primary));
    await a.undo({ verb: 'approve', items: [rows[0]!] });
    expect(undo).toHaveBeenCalledWith('au1');
    expect(audits.size).toBe(0);
  });
});

// ---- Daily Review (D-104) ----
describe('GET /needs?scope= and a decide with a choiceId on the mock', () => {
  let ds: MockDataSource | null = null;
  afterEach(() => {
    ds?.dispose?.();
    ds = null;
  });
  const make = () => (ds = createMockDataSource({ autoplay: false, delays: { enrichMs: 1e8, stepMs: 5, chatTokenMs: 0, verifyMs: 1e8, reevalMs: 1e8 } }));

  it('the route declares the scope query and stays a read', () => {
    expect(routes.listNeeds).toMatchObject({ method: 'GET', path: '/needs', assistant: 'read' });
    expect(NeedsQuery.parse({ scope: 'time' })).toEqual({ scope: 'time' });
    expect(() => NeedsQuery.parse({ scope: 'weekly' })).toThrow();
  });

  it('without a scope the queue is what it was; with one it is ranked, per-row, and totals the seconds', async () => {
    const d = make();
    const plain = NeedsPayload.parse(await d.listNeeds({} as never));
    expect(plain.rows.filter((r) => r.kind === 'time_ready_to_log').map((r) => r.id)).toEqual(['time_ready_to_log:activity']);
    expect(plain.estimateSec).toBeUndefined();
    const all = NeedsPayload.parse(await d.listNeeds({ query: { scope: 'all' } } as never));
    expect(all.total).toBe(all.rows.length);
    expect(all.rows.some((r) => r.id === 'time_ready_to_log:activity')).toBe(false);
    expect(all.rows.filter((r) => r.kind === 'time_ready_to_log').length).toBeGreaterThan(1);
    const tiers = all.rows.map((r) => r.reviewTier!);
    expect(tiers).toEqual([...tiers].sort((a, b) => a - b));
    expect(all.estimateSec).toBe(all.rows.reduce((s, r) => s + (r.estimateSec ?? 0), 0));
    const time = NeedsPayload.parse(await d.listNeeds({ query: { scope: 'time' } } as never));
    expect(time.rows.every((r) => r.reviewScope === 'time')).toBe(true);
    expect(time.byScope!.time!.count).toBe(time.total);
    for (const r of time.rows) {
      expect(r.question, r.id).toBeTruthy();
      expect(r.evidence!.length, r.id).toBeLessThanOrEqual(6);
      expect(r.choices!.length, r.id).toBeLessThanOrEqual(3);
    }
  });

  it('picking an alternate runs patchActivity once: audited, the row leaves, Undo brings it back', async () => {
    const d = make();
    const q = NeedsPayload.parse(await d.listNeeds({ query: { scope: 'time' } } as never));
    const r = q.rows.find((x) => (x.choices ?? []).some((c) => c.id.startsWith('opp:')))!;
    expect(r).toBeTruthy();
    const choice = r.choices!.find((c) => c.id.startsWith('opp:'))!;
    const oppId = choice.id.slice(4);
    const res = await d.decideNeedRow({ params: { id: r.id }, body: { verb: choice.verb, choiceId: choice.id } } as never);
    expect(res.entity).toMatchObject({ route: 'patchActivity', verb: 'accept', undoable: true });
    expect(res.auditId).toBeTruthy();
    const log = await d.getActivityLog({ query: {} } as never);
    expect(log.entries.find((x) => x.id === r.id.split(':')[1])!.oppId).toBe(oppId);
    expect((await d.listNeeds({ query: { scope: 'time' } } as never)).rows.some((x) => x.id === r.id)).toBe(false);
    await d.undoAudit({ params: { id: res.auditId! }, body: {} } as never);
    expect((await d.listNeeds({ query: { scope: 'time' } } as never)).rows.some((x) => x.id === r.id)).toBe(true);
  });
});


describe('the Org62 lane, settled rows and one answer for the rows like it (Phase 2) on the mock', () => {
  it('scope=org62 carries the seed’s missed opps; Dismiss with a choice runs dismissMissed once, audited, Undo brings it back', async () => {
    const d = make();
    const q = NeedsPayload.parse(await d.listNeeds({ query: { scope: 'org62' } } as never));
    expect(q.rows.every((r) => r.reviewScope === 'org62')).toBe(true);
    const plain = NeedsPayload.parse(await d.listNeeds({} as never));
    expect(plain.rows.some((r) => !!r.reviewKind)).toBe(false);
    const m = q.rows.find((r) => r.reviewKind === 'missed_opp');
    expect(m, 'the seed has a missed opp').toBeTruthy();
    const choice = m!.choices![0]!;
    const res = await d.decideNeedRow({ params: { id: m!.id }, body: { verb: choice.verb, choiceId: choice.id } } as never);
    expect(res.entity).toMatchObject({ route: 'dismissMissed', verb: 'dismiss', undoable: true });
    expect(res.auditId).toBeTruthy();
    const after = async () => (await d.listNeeds({ query: { scope: 'org62' } } as never)).rows.some((r) => r.id === m!.id);
    expect(await after()).toBe(false);
    await d.undoAudit({ params: { id: res.auditId! }, body: {} } as never);
    expect(await after()).toBe(true);
  });

  it('scope=all keeps the missed_opp row and no triage guess about the same opp', async () => {
    const q = NeedsPayload.parse(await make().listNeeds({ query: { scope: 'all' } } as never));
    const missed = new Set(q.rows.filter((r) => r.reviewKind === 'missed_opp').map((r) => r.subject));
    expect(missed.size).toBeGreaterThan(0);
    expect(q.rows.filter((r) => r.kind === 'triage_guess' && r.subject && missed.has(r.subject))).toEqual([]);
  });

  it('getSettledRows lists the sure proposals and the internal evidence; approveActivities approves them in ONE change set, Undo restores them', async () => {
    const d = make();
    const s0 = await d.getSettledRows({} as never);
    const ids = [...s0.looksRight.ids, ...s0.internal.ids];
    expect(s0.looksRight.count).toBe(s0.looksRight.ids.length);
    expect(s0.internal.byDay.reduce((n, x) => n + x.count, 0)).toBe(s0.internal.count);
    expect(ids.length, "the seed has a settled row and an internal one").toBeGreaterThanOrEqual(2);
    const log0 = await d.getActivityLog({ query: {} } as never);
    const res = await d.approveActivities({ body: { ids: [...ids, 'nope'] } } as never);
    expect(res.entity.approved.sort()).toEqual([...ids].sort());
    expect(res.entity.skipped.map((x) => x.id)).toEqual(['nope']);
    expect(res.auditId).toBeTruthy();
    const log1 = await d.getActivityLog({ query: {} } as never);
    for (const id of ids) expect(log1.entries.find((e) => e.id === id)!.status, id).toBe('approved');
    expect((await d.getSettledRows({} as never)).looksRight.count).toBe(0);
    await d.undoAudit({ params: { id: res.auditId! }, body: {} } as never);
    const log2 = await d.getActivityLog({ query: {} } as never);
    for (const id of ids) expect(log2.entries.find((e) => e.id === id)!.status, id).toBe(log0.entries.find((e) => e.id === id)!.status);
  });

  it('previewCorrection is read only; applyCorrection sets the opp on the row (and the rows the preview names) in ONE change set', async () => {
    const d = make();
    const log = await d.getActivityLog({ query: {} } as never);
    const row = log.entries.find((e) => ['needs_input', 'proposed'].includes(e.status) && !e.oppId && !e.internal)!;
    expect(row).toBeTruthy();
    const opps = await d.getOppOptions({ query: { entryId: row.id } } as never);
    const oppId = opps.opps[0]!.id;
    const rulesBefore = (await d.getAttributionRules({} as never)).rules.length;
    const prev = await d.previewCorrection({ query: { entryId: row.id, oppId } } as never);
    expect((await d.getAttributionRules({} as never)).rules.length, 'a preview teaches nothing').toBe(rulesBefore);
    expect(prev.alsoFixes.every((a) => a.id !== row.id && ['same recurring series', 'same account', 'same attendee domain'].includes(a.why))).toBe(true);
    const res = await d.applyCorrection({ body: { entryId: row.id, oppId, alsoIds: [...prev.alsoFixes.map((a) => a.id), 'not-a-row'] } } as never);
    expect(res.entity.applied).toEqual([row.id, ...prev.alsoFixes.map((a) => a.id)]);
    expect(res.entity.skipped.map((x) => x.id)).toEqual(['not-a-row']);
    const after = await d.getActivityLog({ query: {} } as never);
    for (const id of res.entity.applied) expect(after.entries.find((e) => e.id === id)!.oppId, id).toBe(oppId);
    expect(res.auditId).toBeTruthy();
    await d.undoAudit({ params: { id: res.auditId! }, body: {} } as never);
    const undone = await d.getActivityLog({ query: {} } as never);
    for (const id of res.entity.applied) expect(undone.entries.find((e) => e.id === id)!.oppId ?? null, id).toBe(log.entries.find((e) => e.id === id)!.oppId ?? null);
    expect((await d.getAttributionRules({} as never)).rules.length, 'Undo takes the learning back').toBe(rulesBefore);
  });
});
