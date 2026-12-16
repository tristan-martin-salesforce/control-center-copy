/**
 * The Daily Review's VDP lane (D-106): item-level rows (company identity, a value, an asset, a value that looks wrong,
 * the AE to add) with the review fields, the routes their verbs run, and the rule that accepting one only stages an
 * Outbox item or saves a mapping, never pushes. Pure rows over fixtures, then GET /needs?scope=vdp and decideNeedRow on
 * the mock. Placeholders only.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { DecideNeedRowRequest, NeedRow, NeedsPayload, type VdpAssetCandidate, type VdpCoverageRow, type VdpStep } from '@/contract';
import { planNeedDecision } from '@/engines/needs/decide';
import { annotateBatches } from '@/engines/needs/review';
import { vdpReviewRows } from '@/engines/needs/providers/vdp-review';
import { createMockDataSource, type MockDataSource } from '@/server/datasource/mock';
import { ctxOf } from './fixtures';

const step = (o: Partial<VdpStep> & Pick<VdpStep, 'id' | 'kind' | 'title'>): VdpStep =>
  ({ detail: null, state: 'todo', who: 'app', apply: null, draftId: null, blockedBy: null, blockedReason: null, gaps: [], handoff: null, candidateIds: [], policy: 'suggest', suggestion: null, autopilot: null, check: 'missing', requires: [], disabled: null, section: 'header', parentKey: null, ...o }) as VdpStep;
const field = (f: string, label: string, o: Record<string, unknown> = {}) => ({ field: f, label, current: null, suggested: null, options: [], required: false, multiline: false, fixed: false, ...o });
const gap = (why: string) => ({ id: 'g', code: 'wrong_fiscal_period', severity: 'medium', title: 't', vdpSlug: 'acme', vdpUrl: null, useCaseId: null, useCaseTitle: null, accountId: null, opportunityId: null, fix: { kind: 'app' }, check: 'wrong', why });
const row = (steps: VdpStep[], o: Partial<VdpCoverageRow> = {}): VdpCoverageRow =>
  ({ vdpSlug: 'acme', vdpId: 'v1', url: 'https://vdp.example.test/vdp/acme', companyName: 'Acme', fiscalYear: 27, fiscalQuarter: 4, accountId: 'A1', opportunityId: null, opportunityName: null, scope: 'current', gaps: [], steps, status: { state: 'open', open: steps.length, appCanFix: steps.length, waiting: 0, label: `${steps.length} open`, nextReadAt: null }, assetItems: [], lastActivityAt: '2026-11-17T10:00:00.000Z', ...o }) as VdpCoverageRow;
const ctxFor = (vdps: VdpCoverageRow[], extra: Record<string, unknown> = {}) => ctxOf({ vdp: { vdps, notInVdp: [], ...extra } as never });

const ENT = step({ id: 'entitlement', kind: 'entitlement', title: 'Set the entitlement', apply: { key: 'acme:entitlement', op: 'update_vdp_header', label: 'Set it', fields: [field('entitlement_leveraged', 'Entitlement leveraged', { required: true, options: ['Data Services', 'Flex', 'Conversations'] })] } as never });
const FISCAL = step({ id: 'fiscal_period', kind: 'fiscal_period', title: 'Fix the fiscal period', check: 'wrong', gaps: [gap('The opp closes FY27 Q4; the VDP says FY27 Q3') as never], apply: { key: 'acme:check:fiscal', op: 'update_vdp_header', label: 'Fix it', fields: [field('fiscal_quarter', 'Fiscal quarter', { current: 3, suggested: '4' })] } as never });
const AE_ADD = step({ id: 'ae_add', kind: 'ae', title: 'Add the AE: Dee Forecast', check: 'wrong', section: 'people', gaps: [gap('The Specialist Forecast names Dee Forecast; the VDP lists Ana') as never], apply: { key: 'acme:owners:ae:add', op: 'set_vdp_owners', label: 'Add them', fields: [field('account_executives', 'AE', { required: true, current: ['ana@example.com'], suggested: ['ana@example.com', 'dee@example.com'] })] } as never });
const AUTO = step({ id: 'ta', kind: 'ta', title: 'TA: Me', policy: 'auto', section: 'people', apply: { key: 'acme:owners:ta', op: 'set_vdp_owners', label: 'Set the TA', fields: [field('technical_architects', 'TA', { required: true, suggested: ['me@example.com'] })] } as never });

describe('item rows', () => {
  const rows = vdpReviewRows(ctxFor([row([ENT, FISCAL, AE_ADD, AUTO])])).rows;
  const by = (k: string) => rows.find((r) => r.reviewKind === k)!;

  it('one row per question, valid, in the VDP lane, kind vdp_change, with the review fields', () => {
    expect(rows.map((r) => r.reviewKind).sort()).toEqual(['vdp_ae', 'vdp_value', 'vdp_wrong']);
    for (const r of rows) {
      NeedRow.parse(r);
      expect(r).toMatchObject({ kind: 'vdp_change', reviewScope: 'vdp', reviewTier: 2 });
      expect(r.question, r.id).toBeTruthy();
      expect(r.evidence!.length).toBeGreaterThan(0);
      expect(r.estimateSec).toBeGreaterThan(0);
      expect(r.verbs.filter((v) => v.primary)).toHaveLength(1);
      expect(r.id).toMatch(/^vdp_change:(value|wrong|ae):/);
    }
  });

  it('autopilot-known items (policy auto) and items with nothing to answer are not questions', () => {
    expect(rows.some((r) => r.id.includes('owners:ta'))).toBe(false);
    const gen = step({ id: 'g', kind: 'ai_fields', title: 'Generate', apply: { key: 'acme:generate:u1', op: 'generate_use_case', label: 'Generate', fields: [] } as never });
    expect(vdpReviewRows(ctxFor([row([gen])])).rows).toEqual([]);
  });

  it('an item that needs a value: the question names the field, enum options are the alternates, the inputs say what to type', () => {
    const r = by('vdp_value');
    expect(r.question).toBe('What goes in Entitlement leveraged for Set the entitlement (Acme)?');
    expect(r.suggestion).toBeNull();
    expect(r.inputs).toEqual([{ field: 'entitlement_leveraged', label: 'Entitlement leveraged', required: true, multiline: false, options: ['Data Services', 'Flex', 'Conversations'], suggested: null, item: 'acme:entitlement' }]);
    expect(r.choices!.map((c) => c.label)).toEqual(['Data Services', 'Flex', 'Conversations']);
    expect(r.verbs.find((v) => v.id === 'accept')!.call).toEqual({ route: 'draftVdpUpdate', params: {}, body: { itemKey: 'acme:entitlement' } });
  });

  it('an alternate runs the same draftVdpUpdate with its value; typed values merge over the verb’s own', () => {
    const r = by('vdp_value');
    const pick = planNeedDecision(r, DecideNeedRowRequest.parse({ verb: 'accept', choiceId: 'opt:2' }));
    expect(pick).toMatchObject({ ok: true, plan: { route: 'draftVdpUpdate', input: { body: { itemKey: 'acme:entitlement', values: { entitlement_leveraged: 'Flex' } } } } });
    const typed = planNeedDecision(r, DecideNeedRowRequest.parse({ verb: 'accept', values: { 'acme:entitlement::entitlement_leveraged': 'Conversations' } }));
    expect(typed).toMatchObject({ ok: true, plan: { input: { body: { values: { entitlement_leveraged: 'Conversations' } } } } });
    expect(planNeedDecision(r, DecideNeedRowRequest.parse({ verb: 'snooze', values: { x: 'y' } }))).toMatchObject({ ok: false, code: 'validation' });
  });

  it('a value that looks wrong: the fix is the suggestion (current → suggested), why is the gap’s; accept stages the item by key', () => {
    const r = by('vdp_wrong');
    expect(r.question).toBe('Fix this on the Acme FY27 Q4 VDP: Fix the fiscal period?');
    expect(r.suggestion).toMatchObject({ label: 'Fiscal quarter: 3 → 4', confidence: 'likely' });
    expect(r.suggestion!.why).toContain('The opp closes FY27 Q4; the VDP says FY27 Q3');
    expect(r.suggestion!.why).toContain('nothing goes to VDP yet');
    expect(r.verbs.find((v) => v.id === 'accept')!.call!.body).toEqual({ itemKey: 'acme:check:fiscal', values: { fiscal_quarter: '4' } });
    expect(r.batchKey).toBe('vdp_change|none|change|fiscal_quarter=4');
  });

  it('"Add the AE": the live list plus the forecast’s AE, staged, never a replace', () => {
    const r = by('vdp_ae');
    expect(r.suggestion!.label).toContain('AE: ana@example.com → ana@example.com, dee@example.com');
    expect(r.verbs.find((v) => v.id === 'accept')!.call).toMatchObject({ route: 'draftVdpUpdate', body: { itemKey: 'acme:owners:ae:add', values: { account_executives: 'ana@example.com, dee@example.com' } } });
    // never the removal route: Remove AE is only ever the user's own click
    expect(JSON.stringify(rows)).not.toContain('removeVdpAe');
  });

  it('rows that make the same change share a key (batchWhy "same change") across VDPs', () => {
    const other = row([{ ...FISCAL, apply: { ...FISCAL.apply!, key: 'globex:check:fiscal' } }], { vdpSlug: 'globex', companyName: 'Globex', accountId: 'A2' });
    const rs = annotateBatches(vdpReviewRows(ctxFor([row([FISCAL]), other])).rows);
    expect(rs.map((r) => r.batchWhy)).toEqual(['same change', 'same change']);
  });

  it('a VDP with any item question loses its one-line company row; one with nothing to ask keeps it', () => {
    expect([...vdpReviewRows(ctxFor([row([ENT, FISCAL])])).covered]).toEqual(['vdp_change:vdp:acme']);
    // an item autopilot applies or one already staged does not stop the other questions from standing in for the row
    expect([...vdpReviewRows(ctxFor([row([ENT, AUTO])])).covered]).toEqual(['vdp_change:vdp:acme']);
    const staged = step({ ...ENT, id: 'x', state: 'staged', apply: { ...ENT.apply!, key: 'acme:other' } });
    expect([...vdpReviewRows(ctxFor([row([ENT, staged])])).covered]).toEqual(['vdp_change:vdp:acme']);
    // nothing askable (only autopilot's or staged items): the company row stays
    expect([...vdpReviewRows(ctxFor([row([AUTO, staged])])).covered]).toEqual([]);
    // Later on the only question does not bring the company row back
    const ctx = ctxOf({ vdp: { vdps: [row([ENT])], notInVdp: [] } as never, decisions: [{ rule: 'needs:vdp_change', subjectId: 'value:acme', kind: 'snooze', until: '2099-01-01T00:00:00.000Z' }] as never });
    expect([...vdpReviewRows(ctx).covered]).toEqual(['vdp_change:vdp:acme']);
  });

  it('Later (snooze) hides the row', () => {
    const ctx = ctxOf({ vdp: { vdps: [row([ENT])], notInVdp: [] } as never, decisions: [{ rule: 'needs:vdp_change', subjectId: 'value:acme', kind: 'snooze', until: '2099-01-01T00:00:00.000Z' }] as never });
    expect(vdpReviewRows(ctx).rows).toEqual([]);
  });
});

describe('company identity and assets', () => {
  const identity = {
    key: 'account:A1',
    state: 'needs_you',
    by: 'rules',
    pick: { kind: 'match', id: 'c1', name: 'Acme' },
    confidence: 0.5,
    deterministic: false,
    reason: 'VDP has “Acme”; Acme Retail has a name of its own',
    alternatives: [
      { pick: { kind: 'match', id: 'c1', name: 'Acme' }, why: 'dupe of the pick', vdpCount: 2 },
      { pick: { kind: 'create', name: 'Acme Retail', aliases: [] }, why: 'Its own name', vdpCount: null },
      { pick: { kind: 'match', id: 'c2', name: 'Acme Group' }, why: 'The parent', vdpCount: 1 },
    ],
    accounts: [{ id: 'A1', name: 'Acme Retail', chain: ['Acme Retail', 'Acme'] }],
    candidates: [],
    hiddenVdps: 0,
    override: null,
  };

  it('needs you: the best guess to confirm, the alternates (top 3, the pick once), Search… opens the dialog; accept saves a mapping', () => {
    const r = vdpReviewRows(ctxOf({ vdp: { vdps: [], notInVdp: [], identities: [identity] } as never })).rows[0]!;
    NeedRow.parse(r);
    expect(r).toMatchObject({ id: 'vdp_change:identity:account:A1', reviewKind: 'vdp_identity', question: 'Which VDP company is Acme Retail?', reviewScope: 'vdp' });
    expect(r.suggestion).toMatchObject({ label: 'Acme', confidence: 'unsure' });
    expect(r.choices!.map((c) => c.label)).toEqual(['Create “Acme Retail”', 'Acme Group']);
    expect(r.verbs.map((v) => v.id)).toEqual(['accept', 'edit', 'snooze']);
    expect(r.verbs.find((v) => v.id === 'edit')).toMatchObject({ label: 'Search…', href: '/activity?view=vdp', call: null });
    const accept = r.verbs.find((v) => v.id === 'accept')!;
    expect(accept).toMatchObject({ undoable: true, call: { route: 'setVdpIdentity', body: { key: 'account:A1', accountIds: ['A1'], pick: { kind: 'match', id: 'c1', name: 'Acme' } } } });
    const alt = planNeedDecision(r, DecideNeedRowRequest.parse({ verb: 'accept', choiceId: 'alt:1' }));
    expect(alt).toMatchObject({ ok: true, plan: { route: 'setVdpIdentity', input: { body: { key: 'account:A1', accountIds: ['A1'], pick: { kind: 'create', name: 'Acme Retail' } } } } });
    // an identity that is resolved or not looked up yet is not a question
    expect(vdpReviewRows(ctxOf({ vdp: { vdps: [], notInVdp: [], identities: [{ ...identity, state: 'resolved' }] } as never })).rows).toEqual([]);
  });

  const cand = (id: string, status: VdpAssetCandidate['status']): VdpAssetCandidate =>
    ({ id, vdpSlug: 'acme', accountId: 'A1', companyName: 'Acme', title: 'Acme QBR deck', url: 'https://docs.example.com/d/9', kind: 'deck', why: 'Shared in #acme-ext after the QBR', confidence: 0.7, origin: 'matcher', status, sources: [{ source: 'slack', label: '#acme-ext · Dana', url: 'https://slack.example/p1', at: '2026-11-16T10:00:00.000Z' }], firstSeenAt: '2026-11-16T10:00:00.000Z', statusAt: null, handoff: {} as never, apply: null, draftId: null }) as VdpAssetCandidate;

  it('an asset candidate the matcher is unsure of: confirm or dismiss through setVdpCandidate, in the backfill tier', () => {
    const r = vdpReviewRows({ ...ctxFor([row([])]), vdpCandidates: [cand('c9', 'unsure'), cand('c8', 'dismissed')] }).rows;
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ id: 'vdp_change:asset:c9', reviewKind: 'vdp_asset', reviewTier: 3, reviewScope: 'vdp' });
    expect(r[0]!.verbs.find((v) => v.id === 'accept')!.call).toEqual({ route: 'setVdpCandidate', params: { id: 'c9' }, body: { status: 'suggested' } });
    expect(r[0]!.verbs.find((v) => v.id === 'dismiss')!.call).toEqual({ route: 'setVdpCandidate', params: { id: 'c9' }, body: { status: 'dismissed' } });
    expect(r[0]!.evidence!.map((e) => e.kind)).toContain('slack');
    NeedRow.parse(r[0]);
  });

  it('a confirmed asset waiting to be added: accept stages the add (draftVdpUpdate), never pushes', () => {
    const item = { candidateId: 'c7', title: 'Acme deck', url: 'https://docs.example.com/d/7', why: 'Shared', confidence: 0.8, state: 'todo', apply: { key: 'asset:c7', op: 'add_vdp_asset', fields: [], label: 'Add it' }, draftId: null, policy: 'suggest', policyReason: null, autopilot: null, requires: [], disabled: null };
    const r = vdpReviewRows(ctxFor([row([], { assetItems: [item] as never })])).rows[0]!;
    expect(r.verbs.find((v) => v.id === 'accept')!.call).toMatchObject({ route: 'draftVdpUpdate', body: { itemKey: 'asset:c7' } });
    expect(r).toMatchObject({ reviewKind: 'vdp_asset', reviewTier: 3 });
  });
});

// ---- the mock DataSource ----
describe('GET /needs?scope=vdp and decideNeedRow on the mock', () => {
  let ds: MockDataSource | null = null;
  afterEach(() => {
    ds?.dispose?.();
    ds = null;
  });
  const make = () => (ds = createMockDataSource({ autoplay: false, delays: { enrichMs: 1e8, stepMs: 5, chatTokenMs: 0, verifyMs: 1e8, reevalMs: 1e8 } }));
  const vdpRows = async (d: MockDataSource) => NeedsPayload.parse(await d.listNeeds({ query: { scope: 'vdp' } } as never)).rows;

  it('the standing queue gains nothing; a VDP review carries the item rows, ranked with assets last', async () => {
    const d = make();
    const plain = NeedsPayload.parse(await d.listNeeds({} as never));
    expect(plain.rows.some((r) => !!r.reviewKind)).toBe(false);
    const q = NeedsPayload.parse(await d.listNeeds({ query: { scope: 'vdp' } } as never));
    expect(q.rows.every((r) => r.reviewScope === 'vdp')).toBe(true);
    const kinds = new Set(q.rows.map((r) => r.reviewKind).filter(Boolean));
    expect([...kinds].sort()).toEqual(['vdp_asset', 'vdp_identity', 'vdp_new_company', 'vdp_value']);
    const tiers = q.rows.map((r) => r.reviewTier!);
    expect(tiers).toEqual([...tiers].sort((a, b) => a - b));
    expect(q.byScope!.vdp!.count).toBe(q.total);
  });

  it('accepting the VDP’s value card stages every one of its items (ready, never sent); the card leaves; the typed value is what is staged', async () => {
    const d = make();
    const r = (await vdpRows(d)).find((x) => x.id === 'vdp_change:value:acme-corp-1')!;
    expect(r).toBeTruthy();
    const res = await d.decideNeedRow({ params: { id: r.id }, body: { verb: 'accept', values: { 'acme-corp-1:entitlement::entitlement_leveraged': 'Flex', 'acme-corp-1:use_case:00000000-0000-4000-8000-000000001002::execution_phase': 'Build', 'acme-corp-1:use_case:00000000-0000-4000-8000-000000001002::execution_target_date': '2027-01-15' } } } as never);
    expect(res.entity).toMatchObject({ route: 'draftVdpUpdate', verb: 'accept' });
    const drafts = (await d.getOutbox({} as never)).admin.items.map((i) => i.draft);
    const keyOf = (x: (typeof drafts)[number]) => (x.destination as { input?: { itemKey?: string } }).input?.itemKey;
    const items = drafts.filter((x) => keyOf(x) === 'acme-corp-1:entitlement');
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ status: 'ready' });
    expect((items[0]!.destination as unknown as { input: { value: string } }).input.value).toBe('Flex');
    expect(items[0]!.attempts).toEqual([]);
    // the use-case item of the same card was staged too, in the same decision
    expect(drafts.filter((x) => keyOf(x)?.startsWith('acme-corp-1:use_case:'))).toHaveLength(1);
    expect((await vdpRows(d)).some((x) => x.id === r.id)).toBe(false);
  });

  it('an identity answer is one audited, undoable setVdpIdentity; Undo brings the row back', async () => {
    const d = make();
    const r = (await vdpRows(d)).find((x) => x.reviewKind === 'vdp_identity')!;
    const res = await d.decideNeedRow({ params: { id: r.id }, body: { verb: 'accept' } } as never);
    expect(res.entity).toMatchObject({ route: 'setVdpIdentity', undoable: true });
    expect(res.auditId).toBeTruthy();
    expect((await vdpRows(d)).some((x) => x.id === r.id)).toBe(false);
    await d.undoAudit({ params: { id: res.auditId! }, body: {} } as never);
    expect((await vdpRows(d)).some((x) => x.id === r.id)).toBe(true);
  });

  it('an asset candidate: Not for this VDP runs setVdpCandidate (a local status), and nothing is sent', async () => {
    const d = make();
    const r = (await vdpRows(d)).find((x) => x.reviewKind === 'vdp_asset' && x.verbs.some((v) => v.call?.route === 'setVdpCandidate' && v.id === 'accept'))!;
    expect(r).toBeTruthy();
    const res = await d.decideNeedRow({ params: { id: r.id }, body: { verb: 'dismiss' } } as never);
    expect(res.entity).toMatchObject({ route: 'setVdpCandidate', verb: 'dismiss' });
    expect((await vdpRows(d)).some((x) => x.id === r.id)).toBe(false);
  });
});
