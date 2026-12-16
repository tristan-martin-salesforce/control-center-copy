/**
 * The Review's VDP trim: the company-level row is dropped when a VDP has item questions, one value card per VDP (inputs
 * merged, accept stages every item, required fields block), and today's VDPs before the backfill (counts agree).
 * Placeholders only.
 */
import { describe, expect, it } from 'vitest';
import { DecideNeedRowRequest, NeedRow, type VdpCoverageRow, type VdpStep } from '@/contract';
import { planNeedDecision } from '@/engines/needs/decide';
import { MAX_INPUTS, vdpReviewRows } from '@/engines/needs/providers/vdp-review';
import { reviewQueue, withoutDuplicatedVdpChanges } from '@/engines/needs/review-order';
import { backfillLabel, backfillRows, isBackfill, reviewCount, reviewTodayLabel, tabCounts, todayRows } from '@/components/review/model';
import { backfillText } from '@/components/review/end-derive';
import { missingInputs, valuesToSend } from '@/components/review/inputs-derive';
import { ctxOf, NOW } from './fixtures';

const step = (o: Partial<VdpStep> & Pick<VdpStep, 'id' | 'kind' | 'title'>): VdpStep =>
  ({ detail: null, state: 'todo', who: 'app', apply: null, draftId: null, blockedBy: null, blockedReason: null, gaps: [], handoff: null, candidateIds: [], policy: 'suggest', suggestion: null, autopilot: null, check: 'missing', requires: [], disabled: null, section: 'header', parentKey: null, ...o }) as VdpStep;
const field = (f: string, label: string, o: Record<string, unknown> = {}) => ({ field: f, label, current: null, suggested: null, options: [], required: false, multiline: false, fixed: false, ...o });
const vdp = (slug: string, steps: VdpStep[], o: Partial<VdpCoverageRow> = {}): VdpCoverageRow =>
  ({ vdpSlug: slug, vdpId: `id-${slug}`, url: `https://vdp.example.test/vdp/${slug}`, companyName: slug.toUpperCase(), fiscalYear: 27, fiscalQuarter: 4, accountId: `A-${slug}`, opportunityId: `O-${slug}`, opportunityName: `${slug} opp`, scope: 'current', gaps: [], steps, status: { state: 'open', open: steps.length, appCanFix: steps.length, waiting: 0, label: `${steps.length} open`, nextReadAt: null }, assetItems: [], lastActivityAt: '2026-11-17T10:00:00.000Z', ...o }) as VdpCoverageRow;

const ENT = (slug: string) => step({ id: 'entitlement', kind: 'entitlement', title: 'Entitlement leveraged is not set', apply: { key: `${slug}:entitlement`, op: 'update_vdp_header', label: 'Set it', fields: [field('entitlement_leveraged', 'Entitlement leveraged', { required: true, options: ['Data Services', 'Flex', 'Conversations', 'Other'] })] } as never });
const USE = (slug: string, n: number) =>
  step({ id: `uc${n}`, kind: 'use_case_fields', title: `Use case ${n}: Persona, Execution phase`, section: 'use_cases', suggestion: { line: 'Persona = VP', basis: ['the stakeholder is VP'], values: { persona: 'VP' } } as never, apply: { key: `${slug}:use_case:${n}`, op: 'update_use_case', label: 'Fill in 2 fields', fields: [field('persona', 'Persona', { required: true }), field('execution_phase', 'Execution phase', { required: true, options: ['Plan', 'Build'] })] } as never });

const activity = (entries: Array<{ oppId?: string; accountName?: string; daysAgo: number }>) => ({
  entries: entries.map((e, i) => ({ id: `e${i}`, oppId: e.oppId ?? null, accountName: e.accountName ?? null, start: new Date(NOW - e.daysAgo * 86_400_000).toISOString(), status: 'proposed' })),
}) as never;
const ctxFor = (vdps: VdpCoverageRow[], extra: Record<string, unknown> = {}) => ctxOf({ vdp: { vdps, notInVdp: [] } as never, ...extra });

describe('one value card per VDP', () => {
  const v = vdp('acme', [USE('acme', 1), USE('acme', 2), ENT('acme')]);
  const rows = vdpReviewRows(ctxFor([v])).rows;

  it('three value items of one VDP are one card whose inputs list every field, prefilled where the app suggests', () => {
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    NeedRow.parse(r);
    expect(r).toMatchObject({ id: 'vdp_change:value:acme', reviewKind: 'vdp_value', reviewScope: 'vdp', subject: 'vdp:acme' });
    expect(r.inputs!.map((i) => [i.item, i.field, i.label, i.suggested])).toEqual([
      ['acme:use_case:1', 'persona', 'Use case 1 · Persona', 'VP'],
      ['acme:use_case:1', 'execution_phase', 'Use case 1 · Execution phase', null],
      ['acme:use_case:2', 'persona', 'Use case 2 · Persona', 'VP'],
      ['acme:use_case:2', 'execution_phase', 'Use case 2 · Execution phase', null],
      ['acme:entitlement', 'entitlement_leveraged', 'Entitlement leveraged', null],
    ]);
    expect(r.suggestion).toMatchObject({ label: '2 of 5 fields prefilled', confidence: 'unsure' });
    expect(r.evidence!.map((e) => e.label)).toEqual(['Use case 1', 'Use case 2', 'Entitlement leveraged is not set', 'The VDP']);
    expect(r.evidence![0]!.detail).toContain('Execution phase (needs you)');
    expect(r.evidence![0]!.detail).toContain('Persona (suggested: VP)');
  });

  it('accept is blocked until every required input is filled (the card’s own rule), then sends every field keyed by its item', () => {
    const r = rows[0]!;
    expect(missingInputs(r, undefined)).toEqual(['Use case 1 · Execution phase', 'Use case 2 · Execution phase', 'Entitlement leveraged']);
    const typed = { 'acme:use_case:1::execution_phase': 'Build', 'acme:use_case:2::execution_phase': 'Plan', 'acme:entitlement::entitlement_leveraged': 'Flex' };
    expect(missingInputs(r, typed)).toEqual([]);
    expect(valuesToSend(r, typed)).toMatchObject({ 'acme:use_case:1::persona': 'VP', 'acme:entitlement::entitlement_leveraged': 'Flex' });
  });

  it('accept plans one draftVdpUpdate per item (the staging path the per-field cards used), each with only its own values', () => {
    const r = rows[0]!;
    const values = { 'acme:use_case:1::execution_phase': 'Build', 'acme:use_case:2::execution_phase': 'Plan', 'acme:entitlement::entitlement_leveraged': 'Flex' };
    const p = planNeedDecision(r, DecideNeedRowRequest.parse({ verb: 'accept', values }));
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const calls = [{ route: p.plan.route, input: p.plan.input }, ...p.plan.then];
    expect(calls.map((c) => c.route)).toEqual(['draftVdpUpdate', 'draftVdpUpdate', 'draftVdpUpdate']);
    expect(calls.map((c) => c.input.body)).toEqual([
      { itemKey: 'acme:use_case:1', values: { persona: 'VP', execution_phase: 'Build' } },
      { itemKey: 'acme:use_case:2', values: { persona: 'VP', execution_phase: 'Plan' } },
      { itemKey: 'acme:entitlement', values: { entitlement_leveraged: 'Flex' } },
    ]);
    // a field the card does not have is refused, never dropped
    expect(planNeedDecision(r, DecideNeedRowRequest.parse({ verb: 'accept', values: { 'acme:other::x': 'y' } }))).toMatchObject({ ok: false, code: 'validation' });
  });

  it('Later is one decision for the whole card, and snoozing it hides every field', () => {
    const later = rows[0]!.verbs.find((x) => x.id === 'snooze')!;
    expect(later.call!.body).toMatchObject({ subjectIds: ['value:acme'] });
    const snoozed = ctxFor([v], { decisions: [{ rule: 'needs:vdp_change', subjectId: 'value:acme', kind: 'snooze', until: '2099-01-01T00:00:00.000Z' }] as never });
    expect(vdpReviewRows(snoozed).rows).toEqual([]);
  });

  it('the title, question and suggestion line read the same counts', () => {
    const r = rows[0]!;
    expect(r.title).toBe('3 of 5 values need you · ACME');
    expect(r.question).toBe('3 of 5 values need you on the ACME FY27 Q4 VDP: what goes in them?');
    expect(r.suggestion!.label).toBe('2 of 5 fields prefilled');
    expect(r.why).toBe('5 fields on 3 items: 2 prefilled, 3 that only you can fill');
    const n = r.inputs!.length;
    const need = r.inputs!.filter((i) => i.required && i.suggested === null).length;
    expect(r.title).toContain(`${need} of ${n}`);
    expect(r.suggestion!.label).toContain(`${r.inputs!.filter((i) => i.suggested !== null).length} of ${n}`);
  });

  it('every input carries the app’s suggestion for its field (the item’s suggested values), not null', () => {
    const sug = { line: 'Priority = 3 - High · Persona = CIO', basis: ['x'], values: { priority: '3 - High', persona: 'CIO' } } as never;
    const item = step({ id: 'uc', kind: 'use_case_fields', title: 'Agent deflection: Priority, Persona, Execution phase', section: 'use_cases', suggestion: sug, apply: { key: 'sug:use_case:1', op: 'update_use_case', label: 'Fill in 3 fields', fields: [field('priority', 'Priority', { required: true, options: ['3 - High', '2 - Medium'] }), field('persona', 'Persona', { required: true }), field('execution_phase', 'Execution phase', { required: true })] } as never });
    const r = vdpReviewRows(ctxFor([vdp('sug', [item])])).rows[0]!;
    expect(r.inputs!.map((i) => [i.field, i.suggested])).toEqual([['priority', '3 - High'], ['persona', 'CIO'], ['execution_phase', null]]);
    expect(r.title).toBe('Agent deflection: Priority, Persona, Execution phase · SUG');
    expect(r.suggestion!.label).toBe('2 of 3 fields prefilled');
    expect(r.question).toBe('What goes in Execution phase for Agent deflection (SUG)?');
  });
});

/** A use-case item with `n` required fields, titled the way the app titles it ("<Use case>: <its field labels>"). */
const UCN = (slug: string, k: number, n: number, labels?: string[]) => {
  const ls = labels ?? Array.from({ length: n }, (_, i) => `Field ${i + 1}`);
  return step({ id: `uc${k}`, kind: 'use_case_fields', title: `Use case ${k}: ${ls.join(', ')}`, section: 'use_cases', apply: { key: `${slug}:use_case:${k}`, op: 'update_use_case', label: `Fill in ${ls.length} fields`, fields: ls.map((l, i) => field(`f${i + 1}`, l, { required: true })) } as never });
};
const PHASE_DATE = ['Execution phase', 'Target date'];

describe('a big VDP is packed into readable cards', () => {
  const big = vdp('big', Array.from({ length: 6 }, (_, i) => USE('big', i + 1)));
  const out = vdpReviewRows(ctxFor([big])).rows;

  it('more than 10 fields in all: items are packed together up to the cap, so there are fewer cards than items', () => {
    // 6 items × 2 fields = 12: one card of five items (10 fields) and one of the last item, not six cards
    expect(out).toHaveLength(2);
    expect(out.map((r) => r.inputs!.length)).toEqual([10, 2]);
    expect(out.every((r) => r.inputs!.length <= MAX_INPUTS)).toBe(true);
    expect(out.flatMap((r) => r.inputs!.map((i) => i.item))).toHaveLength(12);
    for (const r of out) NeedRow.parse(r);
  });

  it('a card of one item names the item in its title, not on every field; ids are the item’s own', () => {
    const r = out[1]!;
    expect(r.id).toBe('vdp_change:value:big:use_case:6');
    expect(r.title).toBe('Use case 6: Persona, Execution phase · BIG');
    expect(r.inputs!.map((i) => i.label)).toEqual(['Persona', 'Execution phase']);
  });

  it('a card of several items has a stable id from its sorted item keys, and every field carries its item', () => {
    const r = out[0]!;
    expect(r.id).toMatch(/^vdp_change:value:big:set:[0-9a-z]+$/);
    expect(r.inputs!.map((i) => i.label)).toEqual(Array.from({ length: 5 }, (_, i) => [`Use case ${i + 1} · Persona`, `Use case ${i + 1} · Execution phase`]).flat());
    expect(new Set(r.inputs!.map((i) => i.label)).size).toBe(10);
  });

  it('ids are deterministic across runs and do not depend on the order the items arrive in', () => {
    expect(vdpReviewRows(ctxFor([big])).rows.map((r) => r.id)).toEqual(out.map((r) => r.id));
    const shuffled = vdp('big', [...big.steps].reverse());
    expect(vdpReviewRows(ctxFor([shuffled])).rows.map((r) => r.id).sort()).toEqual(out.map((r) => r.id).sort());
  });

  it('Later puts off that card only; the other stays', () => {
    const later = out[1]!.verbs.find((x) => x.id === 'snooze')!;
    expect(later.call!.body).toMatchObject({ subjectIds: ['value:big:use_case:6'] });
    const snoozed = ctxFor([big], { decisions: [{ rule: 'needs:vdp_change', subjectId: 'value:big:use_case:6', kind: 'snooze', until: '2099-01-01T00:00:00.000Z' }] as never });
    expect(vdpReviewRows(snoozed).rows.map((r) => r.id)).toEqual([out[0]!.id]);
  });

  it('accepting a packed card stages every item on it, and only those', () => {
    const r = out[0]!;
    const values = Object.fromEntries(r.inputs!.map((i) => [`${i.item}::${i.field}`, 'x']));
    const p = planNeedDecision(r, DecideNeedRowRequest.parse({ verb: 'accept', values }));
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const calls = [{ route: p.plan.route, input: p.plan.input }, ...p.plan.then];
    expect(calls.map((c) => (c.input.body as { itemKey: string }).itemKey)).toEqual(Array.from({ length: 5 }, (_, i) => `big:use_case:${i + 1}`));
  });

  it('packing never exceeds the cap, keeps each item whole, uses fewer cards than one per item, and is stable', () => {
    const sizes = [3, 4, 2, 5, 1, 6, 3, 2, 4, 3, 7, 2];
    const steps = sizes.map((n, i) => UCN('mix', i + 1, n));
    const cards = vdpReviewRows(ctxFor([vdp('mix', steps)])).rows;
    expect(cards.length).toBeLessThan(steps.length);
    expect(cards.every((r) => r.inputs!.length <= MAX_INPUTS)).toBe(true);
    // every item's fields are all on one card
    for (const s of steps) {
      const holders = cards.filter((r) => r.inputs!.some((i) => i.item === s.apply!.key));
      expect(holders).toHaveLength(1);
      expect(holders[0]!.inputs!.filter((i) => i.item === s.apply!.key)).toHaveLength(s.apply!.fields.length);
    }
    expect(new Set(cards.map((r) => r.id)).size).toBe(cards.length);
    expect(vdpReviewRows(ctxFor([vdp('mix', [...steps].reverse())])).rows.map((r) => r.id).sort()).toEqual(cards.map((r) => r.id).sort());
  });

  it('one item with more fields than a card holds splits into “(1 of 2)” cards with stable ids', () => {
    const wide = step({ id: 'w', kind: 'create_use_case', title: 'Add a use case', apply: { key: 'wide:create_use_case', op: 'create_use_case', label: 'Add', fields: Array.from({ length: 14 }, (_, i) => field(`f${i}`, `Field ${i}`, { required: true })) } as never });
    const rs = vdpReviewRows(ctxFor([vdp('wide', [wide])])).rows;
    expect(rs.map((r) => r.id)).toEqual(['vdp_change:value:wide:create_use_case', 'vdp_change:value:wide:create_use_case:2']);
    expect(rs.map((r) => r.title)).toEqual(['Add a use case (1 of 2) · WIDE', 'Add a use case (2 of 2) · WIDE']);
    expect(rs.map((r) => r.inputs!.length)).toEqual([10, 4]);
  });
});

describe('the question names the fields once', () => {
  it('a single item: "What goes in <fields> for <item> (<company>)?", not the title’s field list again', () => {
    const r = vdpReviewRows(ctxFor([vdp('acme', [UCN('acme', 1, 2, PHASE_DATE)])])).rows[0]!;
    expect(r.question).toBe('What goes in Execution phase and Target date for Use case 1 (ACME)?');
    expect(r.title).toBe('Use case 1: Execution phase, Target date · ACME');
    expect(r.suggestion).toBeNull();
    expect(r.evidence![0]!.label).toBe('Use case 1');
  });

  it('title, question and the prefilled line read the same counts', () => {
    const item = UCN('acme', 1, 2, PHASE_DATE);
    item.apply!.fields[0]!.suggested = 'Build';
    const r = vdpReviewRows(ctxFor([vdp('acme', [item])])).rows[0]!;
    expect(r.question).toBe('What goes in Target date for Use case 1 (ACME)?');
    expect(r.suggestion!.label).toBe('1 of 2 fields prefilled');
  });

  it('no question repeats a field label', () => {
    const rs = vdpReviewRows(ctxFor([vdp('acme', [UCN('acme', 1, 2, PHASE_DATE), ENT('acme')]), vdp('solo', [UCN('solo', 1, 2, PHASE_DATE)])])).rows;
    for (const r of rs) for (const l of ['Execution phase', 'Target date']) expect((r.question!.match(new RegExp(l, 'g')) ?? []).length, r.question!).toBeLessThanOrEqual(1);
  });
});

describe('several items on one card are told apart', () => {
  const four = vdp('four', [1, 2, 3, 4].map((k) => UCN('four', k, 2, PHASE_DATE)));
  const card = vdpReviewRows(ctxFor([four])).rows;

  it('four use cases with the same two fields are one card whose every label names its use case', () => {
    expect(card).toHaveLength(1);
    const labels = card[0]!.inputs!.map((i) => i.label);
    expect(labels).toEqual([1, 2, 3, 4].flatMap((k) => [`Use case ${k} · Execution phase`, `Use case ${k} · Target date`]));
    expect(new Set(labels).size).toBe(labels.length);
  });

  it('two items with the same name stay distinguishable', () => {
    const twin = (k: number) => step({ id: `t${k}`, kind: 'use_case_fields', title: 'Agent deflection: Persona', section: 'use_cases', apply: { key: `twin:use_case:${k}`, op: 'update_use_case', label: 'Fill', fields: [field('persona', 'Persona', { required: true })] } as never });
    const labels = vdpReviewRows(ctxFor([vdp('twin', [twin(1), twin(2)])])).rows[0]!.inputs!.map((i) => i.label);
    expect(labels).toEqual(['Agent deflection (1) · Persona', 'Agent deflection (2) · Persona']);
  });

  it('a single-item card does not repeat the item on its fields', () => {
    const one = vdpReviewRows(ctxFor([vdp('one', [UCN('one', 1, 2, PHASE_DATE)])])).rows[0]!;
    expect(one.inputs!.map((i) => i.label)).toEqual(PHASE_DATE);
  });
});

describe('a company VDP lacks is one card, however many Org62 accounts map to it', () => {
  const createCompany = (accountId: string) =>
    step({ id: 'create_company', kind: 'create_company', title: 'Create Globex Corp in VDP', detail: 'VDP has no company by that name yet.', apply: { key: `account:${accountId}:create_company`, op: 'create_company', label: 'Create the company', fields: [field('name', 'Name', { required: true, suggested: 'Globex Corp', fixed: true })] } as never });
  const notIn = (accountId: string, title = 'Globex Corp is not in VDP') => ({ key: `account:${accountId}`, accountId, opportunityId: null, title, step: createCompany(accountId), status: { state: 'open', open: 1, appCanFix: 1, waiting: 0, label: '1 open', nextReadAt: null }, children: [], assetItems: [] }) as never;
  const ctx = (rows: unknown[]) => ctxOf({ vdp: { vdps: [], notInVdp: rows } as never });

  it('two accounts, the same company name (VDP’s equality) are one card with a reviewKind, a question and the accept staging the one create', () => {
    const { rows, covered } = vdpReviewRows(ctx([notIn('A-1'), notIn('A-2', 'Globex, Inc. is not in VDP')]));
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    NeedRow.parse(r);
    expect(r).toMatchObject({ id: 'vdp_change:newco:globex', reviewKind: 'vdp_new_company', reviewScope: 'vdp', kind: 'vdp_change', question: 'Create “Globex Corp” in VDP?' });
    expect(r.verbs.find((v) => v.id === 'accept')!.call).toMatchObject({ route: 'draftVdpUpdate', body: { itemKey: 'account:A-1:create_company' } });
    expect(r.evidence!.find((e) => e.label === 'Org62 accounts')!.detail).toContain('A-2');
    expect([...covered].sort()).toEqual(['vdp_change:new:account:A-1', 'vdp_change:new:account:A-2']);
  });

  it('different companies stay separate cards', () => {
    const other = { ...(notIn('A-3') as object), title: 'Initech is not in VDP' } as never;
    expect(vdpReviewRows(ctx([notIn('A-1'), other])).rows.map((r) => r.id)).toEqual(['vdp_change:newco:globex', 'vdp_change:newco:initech']);
  });

  it('the standing queue shows one row for the company too, and the review drops it for the card', async () => {
    const { vdpChangeProvider } = await import('@/engines/needs/providers/vdp');
    const c = ctx([notIn('A-1'), notIn('A-2')]);
    const standing = vdpChangeProvider.run(c) as NeedRow[];
    expect(standing.map((r) => r.id)).toEqual(['vdp_change:new:account:A-1']);
    const { rows, covered } = vdpReviewRows(c);
    expect(withoutDuplicatedVdpChanges(standing, covered)).toEqual([]);
    expect(rows).toHaveLength(1);
  });
});

describe('the company-level row is dropped when item rows exist', () => {
  const standing = (slug: string): NeedRow => ({ ...NeedRow.parse({ id: `vdp_change:vdp:${slug}`, kind: 'vdp_change', title: `Update the ${slug} VDP`, why: '2 items open', verbs: [{ id: 'review', label: 'Review', href: '/x' }], groupKey: 'admin', urgency: 0.3, since: '2026-11-17T10:00:00.000Z' }) });
  it('drops the standing row of a VDP that has item questions, keeps the others and the item rows themselves', () => {
    const { rows, covered } = vdpReviewRows(ctxFor([vdp('acme', [ENT('acme')]), vdp('globex', [])]));
    const kept = withoutDuplicatedVdpChanges([standing('acme'), standing('globex')], covered);
    expect(kept.map((r) => r.id)).toEqual(['vdp_change:vdp:globex']);
    expect(withoutDuplicatedVdpChanges([...rows, standing('acme')], covered).map((r) => r.id)).toEqual(['vdp_change:value:acme']);
  });
});

describe('today first, backfill behind', () => {
  const ctx = ctxFor([vdp('acme', [ENT('acme')]), vdp('old', [ENT('old')]), vdp('soon', [ENT('soon')])], {
    activity: activity([{ oppId: 'O-acme', daysAgo: 2 }, { accountName: 'Soon', daysAgo: -1 }, { oppId: 'O-old', daysAgo: 30 }]),
  });
  const rows = reviewQueue(vdpReviewRows(ctx).rows, 'vdp');

  it('a VDP with a meeting or logged time in the last week (or tomorrow) is tier 2; one without is tier 3', () => {
    const tier = Object.fromEntries(rows.map((r) => [r.subject, r.reviewTier]));
    expect(tier).toEqual({ 'vdp:acme': 2, 'vdp:soon': 2, 'vdp:old': 3 });
    expect(rows.map((r) => r.subject)).toEqual(['vdp:acme', 'vdp:soon', 'vdp:old']);
  });

  it('with no activity read at all every VDP is today’s (nothing can be told apart)', () => {
    expect(vdpReviewRows(ctxFor([vdp('old', [ENT('old')])])).rows.map((r) => r.reviewTier)).toEqual([2]);
  });

  it('assets stay backfill whatever the activity', () => {
    const item = { candidateId: 'c1', title: 'Deck', url: 'https://d.example.test/1', why: 'Shared', confidence: 0.8, state: 'todo', apply: { key: 'asset:c1', op: 'add_vdp_asset', fields: [], label: 'Add it' }, draftId: null, policy: 'suggest', policyReason: null, autopilot: null, requires: [], disabled: null };
    const out = vdpReviewRows(ctxFor([vdp('acme', [], { assetItems: [item] as never })], { activity: activity([{ oppId: 'O-acme', daysAgo: 0 }]) })).rows;
    expect(out[0]).toMatchObject({ reviewKind: 'vdp_asset', reviewTier: 3 });
  });

  it('the count, the tab, the sidebar and Home read one set: today’s rows, backfill counted apart', () => {
    expect(rows.filter(isBackfill)).toHaveLength(1);
    expect(reviewCount(rows)).toBe(2);
    expect(tabCounts(rows)).toMatchObject({ all: 2, vdp: 2 });
    expect(todayRows(rows)).toHaveLength(reviewCount(rows));
    expect(backfillRows(rows)).toHaveLength(1);
    expect(reviewTodayLabel(rows)).toMatch(/^Review today · 2 · ~\d+ min$/);
    expect(backfillLabel(1)).toBe('Backfill · 1 older item');
    expect(backfillLabel(41)).toBe('Backfill · 41 older items');
  });

  it('the end screen says how many backfill items remain, and nothing when none', () => {
    expect(backfillText(41)).toMatchObject({ title: '41 backfill items left' });
    expect(backfillText(1)!.title).toBe('1 backfill item left');
    expect(backfillText(0)).toBeNull();
  });
});
