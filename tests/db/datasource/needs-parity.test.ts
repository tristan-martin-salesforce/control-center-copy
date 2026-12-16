/**
 * The Needs-you queue (GET /needs, 01 R1) on the mock and on Postgres: the same seed and frozen clock give the same
 * rows per kind, the same row ids (the seed ids translated), the same primary verbs and routes, and a decide through
 * the queue runs the same route with an audit id on both, whose Undo brings the row back. The composition is one pure
 * pass both DataSources run (src/server/datasource/db/needs.ts), so a difference here is a difference in an
 * underlying read. One documented difference: use cases to add (use_case_candidate) are extracted at once on the
 * mock and by the worker's queued `use_cases.extract` job on the db, so a fresh db has none; that kind is compared
 * apart (the db's are a subset of the mock's). DC suggestions are the same (the mock runs the batch at once, the db
 * queues it for the worker): their rows and the verbs they add to a merged row are left out of the comparison.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NeedsPayload, type NeedRow } from '../../../src/contract';
import type { DbHandle } from '../../../src/db/client';
import { DbDataSource } from '../../../src/server/datasource/db';
import { interimRanker } from '../../../src/server/datasource/db/rank';
import type { DataSource } from '../../../src/server/datasource/types';
import { BE1B, loadBoth, openTestDb, type Loaded } from './helpers';

let handle: DbHandle;
let L: Loaded;
let db: DbDataSource;

const list = async (ds: DataSource) => NeedsPayload.parse(await ds.listNeeds({} as never));
const review = async (ds: DataSource, scope: 'time' | 'org62' | 'all' = 'time') => NeedsPayload.parse(await ds.listNeeds({ query: { scope } } as never));
/** A mock row id in the db's ids: `kind:sourceId`, each id segment of the source translated. */
const TAGS = new Set(['vdp', 'new', 'account', 'dep', 'guide']);
const tr = (id: string) => id.split(':').map((p, i) => (i === 0 || TAGS.has(p) ? p : (L.idMap.get(p) ?? p))).join(':');
const QUEUED = new Set(['use_case_candidate', 'dc_suggestion']);
const own = (r: NeedRow) => r.verbs.filter((v) => v.call?.route !== 'decideDcSuggestion' && v.call?.route !== 'decideUseCaseCandidate' && !(v.id === 'edit' && v.feature === 'dealContributions'));
const shapeOf = (r: NeedRow) => ({ kind: r.kind, primary: r.verbs.find((v) => v.primary)?.id, routes: own(r).map((v) => v.call?.route ?? 'href').join(','), groupKey: r.groupKey });

beforeAll(async () => {
  if (!BE1B) return;
  handle = openTestDb();
  L = await loadBoth(handle);
  db = new DbDataSource({ handle, userId: L.userId, clock: { now: () => L.now }, ranker: interimRanker });
});

afterAll(async () => {
  if (BE1B) await handle?.close();
});

describe.runIf(BE1B)('Needs-you queue parity: mock ↔ db', () => {
  it('the same rows per kind, ids and verbs', async () => {
    const m = await list(L.mock);
    const d = await list(db);
    expect(d.partial).toEqual([]);
    const strip = (b: Record<string, number>) => ({ ...b, use_case_candidate: 0, dc_suggestion: 0 });
    expect(strip(d.byKind)).toEqual(strip(m.byKind));
    for (const k of QUEUED) expect(d.byKind[k as "dc_suggestion"] ?? 0).toBeLessThanOrEqual(m.byKind[k as "dc_suggestion"] ?? 0);
    const mine = new Map(m.rows.filter((r) => !QUEUED.has(r.kind)).map((r) => [tr(r.id), shapeOf(r)]));
    const theirs = new Map(d.rows.filter((r) => !QUEUED.has(r.kind)).map((r) => [r.id, shapeOf(r)]));
    expect([...theirs.keys()].sort()).toEqual([...mine.keys()].sort());
    for (const [id, s] of mine) expect(theirs.get(id), id).toEqual(s);
  });

  it('a decide runs the same route on both, audited, and Undo brings the row back', async () => {
    const m = await list(L.mock);
    const r = m.rows.find((x) => x.kind === 'triage_guess' && x.verbs.find((v) => v.primary)?.id === 'accept');
    expect(r).toBeTruthy();
    const mr = await L.mock.decideNeedRow({ params: { id: r!.id }, body: { verb: 'accept' } } as never);
    const dr = await db.decideNeedRow({ params: { id: tr(r!.id) }, body: { verb: 'accept' } } as never);
    expect(dr.entity.route).toBe(mr.entity.route);
    expect(dr.auditId).toBeTruthy();
    expect((await list(db)).rows.some((x) => x.id === tr(r!.id))).toBe(false);
    await db.undoAudit({ params: { id: dr.auditId! }, body: {} } as never);
    expect((await list(db)).rows.some((x) => x.id === tr(r!.id))).toBe(true);
    await L.mock.undoAudit({ params: { id: mr.auditId! }, body: {} } as never);
  });
  // D-104 Daily Review: the per-activity-row questions and a decide through a choiceId
  // the tier differs only where a DC suggestion unlocks it: the db queues DC batches for the worker (see the header), the mock runs them at once
  const reviewShape = (r: NeedRow) => ({ scope: r.reviewScope, question: r.question, choices: (r.choices ?? []).length, suggested: !!r.suggestion, primary: r.verbs.find((v) => v.primary)?.call?.route ?? 'href', sec: r.estimateSec });

  it('GET /needs?scope=time: the same questions, ranks and shapes on both', async () => {
    const m = await review(L.mock);
    const d = await review(db);
    expect(d.partial).toEqual([]);
    const mine = new Map(m.rows.map((r) => [tr(r.id), reviewShape(r)]));
    const theirs = new Map(d.rows.map((r) => [r.id, reviewShape(r)]));
    expect([...theirs.keys()].sort()).toEqual([...mine.keys()].sort());
    for (const [id, s] of mine) expect(theirs.get(id), id).toEqual(s);
    for (const r of m.rows) expect(d.rows.find((x) => x.id === tr(r.id))!.reviewTier!, r.id).toBeGreaterThanOrEqual(r.reviewTier!);
    expect(d.estimateSec).toBe(m.estimateSec);
  });

  it('a decide with a choiceId is one audited patchActivity on both, and Undo brings the question back', async () => {
    const m = await review(L.mock);
    const r = m.rows.find((x) => (x.choices ?? []).some((c) => c.id.startsWith('opp:')));
    expect(r).toBeTruthy();
    const c = r!.choices!.find((x) => x.id.startsWith('opp:'))!;
    const mr = await L.mock.decideNeedRow({ params: { id: r!.id }, body: { verb: c.verb, choiceId: c.id } } as never);
    // the db's opp ids are its own: pick the same alternate by position
    const dRow = (await review(db)).rows.find((x) => x.id === tr(r!.id))!;
    const dc = dRow.choices!.find((x) => x.id.startsWith('opp:'))!;
    const dr = await db.decideNeedRow({ params: { id: dRow.id }, body: { verb: dc.verb, choiceId: dc.id } } as never);
    expect(dr.entity.route).toBe(mr.entity.route);
    expect(dr.entity.route).toBe('patchActivity');
    expect(dr.auditId).toBeTruthy();
    expect((await review(db)).rows.some((x) => x.id === dRow.id)).toBe(false);
    await db.undoAudit({ params: { id: dr.auditId! }, body: {} } as never);
    expect((await review(db)).rows.some((x) => x.id === dRow.id)).toBe(true);
    await L.mock.undoAudit({ params: { id: mr.auditId! }, body: {} } as never);
  });
  // D-104 Phase 2: the Org62 lane, settled rows and one answer for the rows like it
  const org62Shape = (r: NeedRow) => ({ kind: r.kind, reviewKind: r.reviewKind, scope: r.reviewScope, primary: r.verbs.find((v) => v.primary)?.call?.route ?? 'href', routes: r.verbs.map((v) => v.call?.route ?? 'href').join(','), sec: r.estimateSec });

  it('GET /needs?scope=org62: the same missed-opp, correction and not-found rows on both', async () => {
    const m = await review(L.mock, 'org62');
    const d = await review(db, 'org62');
    expect(d.partial).toEqual([]);
    const lane = (r: NeedRow) => !!r.reviewKind;
    const mine = new Map(m.rows.filter(lane).map((r) => [r.reviewKind + ':' + r.title, org62Shape(r)]));
    const theirs = new Map(d.rows.filter(lane).map((r) => [r.reviewKind + ':' + r.title, org62Shape(r)]));
    expect([...theirs.keys()].sort()).toEqual([...mine.keys()].sort());
    for (const [k, s] of mine) expect(theirs.get(k), k).toEqual(s);
    expect((await list(db)).rows.some(lane)).toBe(false);
  });

  it('getSettledRows: the same settled rows on both', async () => {
    const m = await L.mock.getSettledRows({} as never);
    const d = await db.getSettledRows({} as never);
    expect(d.looksRight.ids.sort()).toEqual(m.looksRight.ids.map((i) => L.idMap.get(i) ?? i).sort());
    expect(d.internal.ids.sort()).toEqual(m.internal.ids.map((i) => L.idMap.get(i) ?? i).sort());
    expect([d.looksRight.hours, d.internal.hours, d.internal.byDay]).toEqual([m.looksRight.hours, m.internal.hours, m.internal.byDay]);
  });

  it('approveActivities approves the settled rows in ONE change set; Undo restores them', async () => {
    const s = await db.getSettledRows({} as never);
    const ids = [...s.looksRight.ids, ...s.internal.ids];
    expect(ids.length).toBeGreaterThanOrEqual(2);
    const before = await db.getActivityLog({ query: {} } as never);
    const res = await db.approveActivities({ body: { ids: [...ids, 'not-a-row'] } } as never);
    expect(res.entity.approved.sort()).toEqual([...ids].sort());
    expect(res.entity.skipped.map((x) => x.id)).toEqual(['not-a-row']);
    expect(res.auditId).toBeTruthy();
    const after = await db.getActivityLog({ query: {} } as never);
    for (const id of ids) expect(after.entries.find((e) => e.id === id)!.status, id).toBe('approved');
    expect((await db.getSettledRows({} as never)).looksRight.count).toBe(0);
    await db.undoAudit({ params: { id: res.auditId! }, body: {} } as never);
    const undone = await db.getActivityLog({ query: {} } as never);
    for (const id of ids) expect(undone.entries.find((e) => e.id === id)!.status, id).toBe(before.entries.find((e) => e.id === id)!.status);
  });

  it('previewCorrection reads only; applyCorrection sets the opp in ONE change set, teaches one rule, and Undo takes both back', async () => {
    const log = await db.getActivityLog({ query: {} } as never);
    const row = log.entries.find((e) => ['needs_input', 'proposed'].includes(e.status) && !e.oppId && !e.internal)!;
    expect(row).toBeTruthy();
    const oppId = (await db.getOppOptions({ query: { entryId: row.id } } as never)).opps[0]!.id;
    const rules0 = (await db.getAttributionRules({} as never)).rules.length;
    const prev = await db.previewCorrection({ query: { entryId: row.id, oppId } } as never);
    expect((await db.getAttributionRules({} as never)).rules.length).toBe(rules0);
    const res = await db.applyCorrection({ body: { entryId: row.id, oppId, alsoIds: [...prev.alsoFixes.map((a) => a.id), 'not-a-row'] } } as never);
    expect(res.entity.applied).toEqual([row.id, ...prev.alsoFixes.map((a) => a.id)]);
    expect(res.entity.skipped.map((x) => x.id)).toEqual(['not-a-row']);
    expect(res.auditId).toBeTruthy();
    const after = await db.getActivityLog({ query: {} } as never);
    for (const id of res.entity.applied) expect(after.entries.find((e) => e.id === id)!.oppId, id).toBe(oppId);
    expect((await db.getAttributionRules({} as never)).rules.length, 'one answer teaches at most a few rules, never one per row').toBeLessThanOrEqual(rules0 + 3);
    await db.undoAudit({ params: { id: res.auditId! }, body: {} } as never);
    const undone = await db.getActivityLog({ query: {} } as never);
    for (const id of res.entity.applied) expect(undone.entries.find((e) => e.id === id)!.oppId ?? null, id).toBe(log.entries.find((e) => e.id === id)!.oppId ?? null);
    expect((await db.getAttributionRules({} as never)).rules.length).toBe(rules0);
  });
});
