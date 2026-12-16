/**
 * D-106 Remove AE, end to end on the pure parts and the mock DataSource: the item it stages (the live AE list minus one
 * email, guarded on the live list, the TA untouched), the product rule (never the last AE), the fold with a staged AE
 * item, the shorter list the payload now allows (never an empty one), the adapter's live check and read-back (the
 * removed email must be ABSENT), autopilot never applying it, a read never withdrawing it, the tree's people and the
 * push history. Placeholders only; nothing real is called.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { routes, type Draft, type VdpPushRun } from '../../src/contract';
import { autopilotRefusal } from '../../src/outbox/autopilot';
import { buildVdpTree } from '../../src/engines/vdp/tree';
import { goneVdpDrafts } from '../../src/engines/vdp/status';
import { vdpPeople } from '../../src/engines/vdp/owners';
import { derivePushHistory, pushHistoryRunOf } from '../../src/lib/vdp/push-history';
import { vdpCapabilities } from '../../src/lib/vdp/capabilities';
import { coerceVdpValue, removedOwners, vdpActionPayload } from '../../src/lib/vdp/payload';
import { adapterFor } from '../../src/outbox/adapters';
import { SHIPPED_VDP_TOOLS } from '../../src/mock/vdp';
import { createMockDataSource } from '../../src/server/datasource/mock';
import { actionDraftFor, withUnknownAeNote } from '../../src/server/vdp/coverage';
import { AE_FOLDED_REASON, liveAeEmails, planAddAe, planRemoveAe } from '../../src/server/vdp/owners-remove';
import { AppError } from '../../src/server/errors';
import { NOW, vdp } from './gap-fixtures';

const P = (email: string, name: string) => ({ email, name, placeholder: false });
const A = P('ana@example.com', 'Ana Placeholder');
const B = P('bo@example.com', 'Bo Placeholder');
const C = P('cy@example.com', 'Cy Placeholder');
const caps = vdpCapabilities({ tools: SHIPPED_VDP_TOOLS, deliverableTypes: null, companies: [], readAt: NOW });
const two = vdp({ aes: [A, B] });
const plan = (o: Partial<Parameters<typeof planRemoveAe>[0]> = {}) => planRemoveAe({ snap: two, slug: 'acme', email: 'bo@example.com', drafts: [], caps, ...o });
const rendered = () => ({ html: '', text: '' }) as never;
const staged = (dest: Parameters<typeof actionDraftFor>[0], id: string, status: Draft['status'] = 'ready', at = NOW): Draft => ({ ...actionDraftFor(dest, { id, now: at, rendered }), status });
const invalidWith = (f: () => unknown) => { try { f(); } catch (e) { return e as AppError; } return null; };

describe('the item Remove AE stages', () => {
  it('ONE set_vdp_owners call: the live AE list minus that email, guarded on the live list; the TA is not sent', () => {
    const { dest, supersedes, name } = plan();
    expect(name).toBe('Bo Placeholder');
    expect(supersedes).toBeNull();
    expect(dest.action).toBe('vdp.set_vdp_owners');
    expect(dest.target.label).toContain('Remove AE Bo Placeholder');
    expect(dest.changes).toEqual([{ label: 'AE', before: 'ana@example.com, bo@example.com', after: 'ana@example.com' }]);
    const p = vdpActionPayload(dest);
    expect(p).toMatchObject({ tool: 'set_vdp_owners', vdp_id: 'v1', fields: [{ field: 'account_executives', before: ['ana@example.com', 'bo@example.com'], after: ['ana@example.com'] }] });
    expect(p.args).toEqual({ vdp_id: 'v1', account_executives: ['ana@example.com'] });
    expect(adapterFor('vdp').toolCall(p, 'send')).toEqual({ server: 'vdp-app-fir', tool: 'set_vdp_owners', args: { vdp_id: 'v1', account_executives: ['ana@example.com'] } });
    expect(JSON.stringify(p.args)).not.toContain('technical_architects');
  });

  it('matches the email case-insensitively and names the person by email when VDP has no name', () => {
    const noName = vdp({ aes: [A, { email: 'bo@example.com', name: null, placeholder: false }] });
    expect(planRemoveAe({ snap: noName, slug: 'acme', email: ' BO@Example.com ', drafts: [], caps }).name).toBe('bo@example.com');
  });

  it('never the last AE: "A VDP needs one AE: add the new one first." (VDP itself would allow it)', () => {
    const e = invalidWith(() => plan({ snap: vdp({ aes: [A] }), email: 'ana@example.com' }));
    expect(e).toBeInstanceOf(AppError);
    expect(e).toMatchObject({ code: 'validation', message: 'A VDP needs one AE: add the new one first.' });
  });

  it('refuses an email that is not an AE here, a malformed one, an unknown VDP, and a VDP MCP without set_vdp_owners', () => {
    expect(invalidWith(() => plan({ email: 'zed@example.com' }))?.message).toMatch(/not listed as an AE/);
    expect(invalidWith(() => plan({ email: 'not-an-email' }))?.message).toMatch(/not an email/);
    expect(invalidWith(() => plan({ snap: undefined }))).toMatchObject({ code: 'not_found' });
    const off = vdpCapabilities({ tools: SHIPPED_VDP_TOOLS.filter((t) => t.name !== 'set_vdp_owners'), deliverableTypes: null, companies: [], readAt: NOW });
    expect(invalidWith(() => plan({ caps: off }))?.message).toMatch(/set_vdp_owners/);
  });

  it('people VDP lists without an email cannot be named: they are not in the guard list', () => {
    expect(liveAeEmails(vdp({ aes: [A, { email: null, name: 'No Email', placeholder: false }] }))).toEqual(['ana@example.com']);
  });
});

describe('folding with a staged AE item for the same VDP', () => {
  const live = ['ana@example.com', 'bo@example.com'];
  const add = () => {
    const base = plan({ snap: vdp({ aes: [A, B, C] }), email: 'cy@example.com' }).dest;
    // an "Add the AE" item staged earlier: live list plus the forecast's AE, under the add's item key
    const input = { ...(base.input as object), before: live, value: [...live, 'dee@example.com'], changes: [{ field: 'account_executives', before: live, value: [...live, 'dee@example.com'] }], itemKey: 'acme:owners:ae:add' };
    return staged({ ...base, input } as never, 'd-add');
  };

  it('starts from the staged list, replaces it, and keeps its item key; the old item is the one to discard', () => {
    const old = add();
    const p = plan({ drafts: [old] });
    expect(p.supersedes?.id).toBe('d-add');
    const inp = p.dest.input as { value: string[]; before: string[]; itemKey: string };
    expect(inp.value).toEqual(['ana@example.com', 'dee@example.com']);
    expect(inp.before).toEqual(live);
    expect(inp.itemKey).toBe('acme:owners:ae:add');
    expect(p.dest.target.label).toContain('with the AE to add');
    expect(AE_FOLDED_REASON).toMatch(/folded/);
  });

  it('a staged item built on a list VDP no longer has is left alone (it would be refused as a conflict anyway)', () => {
    const stale = add();
    const p = plan({ snap: vdp({ aes: [A, B, P('new@example.com', 'New')] }), email: 'bo@example.com', drafts: [stale] });
    expect(p.supersedes).toBeNull();
    expect((p.dest.input as { value: string[] }).value).toEqual(['ana@example.com', 'new@example.com']);
  });

  it('removing the same person twice is refused; removing the second-to-last of a fold still keeps one AE', () => {
    const first = plan({ snap: vdp({ aes: [A, B, C] }), email: 'cy@example.com' });
    const d1 = staged(first.dest, 'd-1');
    expect(invalidWith(() => planRemoveAe({ snap: vdp({ aes: [A, B, C] }), slug: 'acme', email: 'cy@example.com', drafts: [d1], caps }))?.message).toMatch(/staged already/);
    const second = planRemoveAe({ snap: vdp({ aes: [A, B, C] }), slug: 'acme', email: 'bo@example.com', drafts: [d1], caps });
    expect(second.supersedes?.id).toBe('d-1');
    expect((second.dest.input as { value: string[]; itemKey: string }).value).toEqual(['ana@example.com']);
    expect((second.dest.input as { itemKey: string }).itemKey).toBe('acme:owners:ae:remove');
    const third = invalidWith(() => planRemoveAe({ snap: vdp({ aes: [A, B, C] }), slug: 'acme', email: 'ana@example.com', drafts: [staged(second.dest, 'd-2')], caps }));
    expect(third?.message).toBe('A VDP needs one AE: add the new one first.');
  });

  it('a discarded or sent item is never folded', () => {
    const d = staged(plan().dest, 'd-x', 'discarded');
    expect(plan({ drafts: [d] }).supersedes).toBeNull();
  });
});

describe('the payload: shorter, never empty', () => {
  it('a shorter non-empty list is valid; [] is still refused; removedOwners names who goes', () => {
    expect(coerceVdpValue('set_vdp_owners', 'account_executives', ['ana@example.com'])).toEqual({ ok: true, value: ['ana@example.com'] });
    expect(coerceVdpValue('set_vdp_owners', 'account_executives', [])).toMatchObject({ ok: false });
    expect(removedOwners({ field: 'account_executives', before: ['Ana@example.com', 'bo@example.com'], value: ['ana@example.com'] })).toEqual(['bo@example.com']);
    expect(removedOwners({ field: 'account_executives', before: ['ana@example.com'], value: ['ana@example.com', 'bo@example.com'] })).toEqual([]);
    expect(removedOwners({ field: 'persona', before: 'x', value: 'y' })).toEqual([]);
  });
});

describe('the adapter: live check and read-back (set_vdp_owners)', () => {
  const a = adapterFor('vdp');
  const payload = () => vdpActionPayload(plan().dest);
  const vdpRow = (aes: string[]) => async () => ({ text: JSON.stringify({ vdp: { id: 'v1', accountExecutives: aes.map((email) => ({ email })) } }) });

  it('goes while VDP still lists who the item was built on', async () => {
    await expect(a.preflight!(vdpRow(['ana@example.com', 'bo@example.com']), { payload: payload(), mode: 'send' })).resolves.toEqual({ ok: true });
  });

  it('is already done once the person is gone (not "VDP already lists them"), and a changed list is a conflict', async () => {
    await expect(a.preflight!(vdpRow(['ana@example.com']), { payload: payload(), mode: 'send' })).resolves.toMatchObject({ ok: false, code: 'already_in_vdp', detail: expect.stringContaining('no longer lists') });
    await expect(a.preflight!(vdpRow(['ana@example.com', 'bo@example.com', 'cy@example.com']), { payload: payload(), mode: 'send' })).resolves.toMatchObject({ ok: false, code: 'conflict' });
  });

  it('an add still reads as before: already listed is already_in_vdp', async () => {
    const add = vdpActionPayload({ action: 'vdp.set_vdp_owners', input: { vdpSlug: 'acme', vdpId: 'v1', field: 'account_executives', before: ['ana@example.com'], value: ['ana@example.com', 'bo@example.com'], changes: [{ field: 'account_executives', before: ['ana@example.com'], value: ['ana@example.com', 'bo@example.com'] }] } });
    await expect(a.preflight!(vdpRow(['ana@example.com', 'bo@example.com']), { payload: add, mode: 'send' })).resolves.toMatchObject({ ok: false, code: 'already_in_vdp' });
    await expect(a.preflight!(vdpRow(['ana@example.com']), { payload: add, mode: 'send' })).resolves.toEqual({ ok: true });
  });

  it('read-back confirms only when the removed email is ABSENT and the rest present', async () => {
    const ctx = { payload: payload(), mode: 'send' as const, write: { externalId: null, link: null } };
    await expect(a.readback(vdpRow(['ana@example.com']), ctx)).resolves.toMatchObject({ readback: 'confirmed' });
    await expect(a.readback(vdpRow(['ana@example.com', 'bo@example.com']), ctx)).resolves.toMatchObject({ readback: 'unconfirmed', detail: expect.stringContaining('account_executives') });
    await expect(a.readback(vdpRow(['bo@example.com']), ctx)).resolves.toMatchObject({ readback: 'unconfirmed' });
  });
});

describe('autopilot never removes, and a read never withdraws it', () => {
  const sending = { channels: { vdp: { autopilot: true } } } as never;

  it('the Outbox door refuses a removal with autopilot on, even with nothing else wrong', () => {
    expect(autopilotRefusal(plan().dest, sending)).toMatch(/never removes a person/);
    // an add that fills an empty role is still autopilot's
    const fill = { ...plan().dest, input: { vdpSlug: 'acme', vdpId: 'v1', field: 'account_executives', before: null, value: ['ana@example.com'], changes: [] } };
    expect(autopilotRefusal(fill as never, sending)).toBeNull();
  });

  it('a staged removal has no open step, yet goneVdpDrafts keeps it', () => {
    const d = staged(plan().dest, 'd-rm', 'ready', '2026-11-01T00:00:00.000Z');
    const cov = { vdps: [], notInVdp: [], lastReadAt: '2026-11-09T00:00:00.000Z' } as never;
    expect(goneVdpDrafts(cov, [d])).toEqual([]);
    const other = staged({ ...plan().dest, input: { ...(plan().dest.input as object), itemKey: 'acme:owners:ta' } } as never, 'd-other', 'ready', '2026-11-01T00:00:00.000Z');
    expect(goneVdpDrafts(cov, [other])).toEqual(['d-other']);
  });
});

describe('who the VDP lists, on the tree', () => {
  it('the VDP node carries its AEs and TAs ({name, email}); people without an email are left out', () => {
    const cov = {
      vdps: [{ vdpSlug: 'acme', companyName: 'Acme', accountId: 'A1', scope: 'current', url: null, fiscalYear: 27, fiscalQuarter: 4, opportunityNames: [], status: { state: 'open', open: 1, appCanFix: 0, waiting: 0, label: '1 open', nextReadAt: null }, assetItems: [], summary: { people: { aes: [{ name: 'Ana Placeholder', email: 'ana@example.com' }, { name: 'No Email', email: null }], tas: [{ name: null, email: 'me@example.com' }], collaborators: [], stakeholders: [] }, useCases: [], assets: [] }, steps: [{ id: 's', kind: 'entitlement', title: 'Set it', detail: null, state: 'todo', who: 'app', apply: null, draftId: null, blockedBy: null, blockedReason: null, gaps: [], handoff: null, candidateIds: [], section: 'header', parentKey: null }] }],
      notInVdp: [],
    } as never;
    const node = buildVdpTree(cov)[0]!.vdps[0]!;
    expect(node.aes).toEqual([{ name: 'Ana Placeholder', email: 'ana@example.com' }]);
    expect(node.tas).toEqual([{ name: null, email: 'me@example.com' }]);
  });
});

describe('the pre-check on an AE item', () => {
  const people = vdpPeople({ vdps: [{ aes: [A], tas: [], collaborators: [], createdBy: null }], names: [['dee@example.com', 'Dee Forecast']] });
  const step = (suggested: string[], current: string[] | null) => ({ id: 'ae', kind: 'ae', title: 'Add the AE', detail: 'The forecast names Dee.', apply: { key: 'acme:owners:ae:add', op: 'set_vdp_owners', label: 'Add them', fields: [{ field: 'account_executives', label: 'AE', current, suggested, options: [], required: true, multiline: false, fixed: false }] } }) as never;

  it('names an email VDP never showed the app, and what happens (the whole call fails); the AE already listed is not flagged', () => {
    const out = withUnknownAeNote(step(['ana@example.com', 'dee@example.com'], ['ana@example.com']), people);
    expect(out.detail).toContain('VDP has not shown Dee Forecast on any VDP yet');
    expect(out.detail).toContain('refuses the whole list');
    expect(withUnknownAeNote(step(['ana@example.com'], ['ana@example.com']), people).detail).toBe('The forecast names Dee.');
  });
});

describe('the push history (Sending lane)', () => {
  const node = (key: string, state: VdpPushRun['nodes'][number]['state'], detail: string | null = null, companyName = 'Acme') => ({ key, title: `Item ${key}`, companyName, op: 'update_vdp_header', requires: [], draftId: null, state, detail, externalId: null, slug: null, at: null });
  const run = (id: string, o: Partial<VdpPushRun> & { nodes: VdpPushRun['nodes'] }): VdpPushRun => ({ at: '2026-11-10T10:00:00.000Z', dryRun: false, state: 'done', finishedAt: '2026-11-10T10:05:00.000Z', ...o, id }) as VdpPushRun;

  it('running, needs_fix (failures with their errors) and done, with counts and a title', () => {
    expect(pushHistoryRunOf(run('r1', { state: 'running', finishedAt: null, nodes: [node('a', 'applied'), node('b', 'queued')] }))).toMatchObject({ state: 'running', counts: { total: 2, done: 1, failed: 0, skipped: 0, waiting: 1 } });
    const fix = pushHistoryRunOf(run('r2', { nodes: [node('a', 'applied'), node('b', 'failed', 'VDP refused the AE list'), node('c', 'skipped'), node('d', 'failed', null, 'Globex')] }));
    expect(fix).toMatchObject({ state: 'needs_fix', title: 'Acme and 1 more · 4 items', counts: { done: 1, failed: 2, skipped: 1 } });
    expect(fix.failures).toEqual([
      { itemKey: 'b', title: 'Item b', error: 'VDP refused the AE list' },
      { itemKey: 'd', title: 'Item d', error: expect.stringContaining('It failed') },
    ]);
    expect(pushHistoryRunOf(run('r3', { dryRun: true, nodes: [node('a', 'dry_run')] }))).toMatchObject({ state: 'done', title: 'Acme · 1 item · dry run', dryRun: true });
  });

  it('a stopped push with items left reads needs_fix; finishedThisWeek counts done pushes of the last 7 days', () => {
    expect(pushHistoryRunOf(run('r4', { state: 'stopped', nodes: [node('a', 'applied'), node('b', 'queued')] })).state).toBe('needs_fix');
    const now = Date.parse('2026-11-12T00:00:00.000Z');
    const h = derivePushHistory([run('new', { nodes: [node('a', 'applied')] }), run('old', { finishedAt: '2026-11-01T10:00:00.000Z', nodes: [node('a', 'applied')] }), run('bad', { nodes: [node('a', 'failed')] })], now);
    expect(h.runs.map((r) => [r.id, r.state])).toEqual([['new', 'done'], ['old', 'done'], ['bad', 'needs_fix']]);
    expect(h.finishedThisWeek).toBe(1);
  });
});

describe('removeVdpAe on the mock DataSource', () => {
  let ds: ReturnType<typeof createMockDataSource>;
  beforeEach(() => {
    ds = createMockDataSource({ autoplay: false, delays: { enrichMs: 1e8, reevalMs: 1e8, stepMs: 1e8, verifyMs: 1e8, chatTokenMs: 0 } });
    ds.clock.freeze(new Date(ds.loaded.seed.meta.asOf));
    ds.resetStore();
  });
  afterEach(() => ds.dispose());

  it('the route is stage-class for the Assistant, POST /deals/vdp/ae-remove', () => {
    expect(routes.removeVdpAe).toMatchObject({ method: 'POST', path: '/deals/vdp/ae-remove', assistant: 'stage' });
  });

  it('stages one draft (ready, not sent), audited; a second removal folds into it; the last AE is refused', async () => {
    const snap = ds.vdpSnapshots().find((s) => s.slug === 'acme-corp-1')!;
    snap.aes = [A, B, C];
    const one = await ds.removeVdpAe({ body: { vdpSlug: 'acme-corp-1', email: 'cy@example.com' } } as never);
    expect(one.entity.draft).toMatchObject({ status: 'ready', mode: 'send' });
    expect(one.entity.destination.target.label).toContain('Remove AE Cy Placeholder');
    expect(one.auditId).toBeTruthy();
    const two = await ds.removeVdpAe({ body: { vdpSlug: 'acme-corp-1', email: 'bo@example.com' } } as never);
    expect((two.entity.destination.input as { value: string[] }).value).toEqual(['ana@example.com']);
    const drafts = (await ds.getOutbox({} as never)).admin.items.map((i) => i.draft).filter((d) => (d.destination as { action?: string }).action === 'vdp.set_vdp_owners');
    expect(drafts.map((d) => d.id)).toEqual([two.entity.draft.id]);
    await expect(ds.removeVdpAe({ body: { vdpSlug: 'acme-corp-1', email: 'ana@example.com' } } as never)).rejects.toMatchObject({ message: 'A VDP needs one AE: add the new one first.' });
  });

  const aeDrafts = async () => (await ds.getOutbox({} as never)).admin.items.map((i) => i.draft).filter((d) => (d.destination as { action?: string }).action === 'vdp.set_vdp_owners');
  const value = (r: { entity: { destination: { input?: unknown } } }) => (r.entity.destination.input as { value: string[] }).value;

  it('+ Add AE (draftVdpUpdate, a typed email, no item) stages the live list plus them; it is not refused', async () => {
    ds.vdpSnapshots().find((s) => s.slug === 'acme-corp-1')!.aes = [A, B];
    const r = await ds.draftVdpUpdate({ body: { vdpSlug: 'acme-corp-1', op: 'set_vdp_owners', field: 'account_executives', value: 'Dee@Example.com' } } as never);
    expect(value(r)).toEqual(['ana@example.com', 'bo@example.com', 'dee@example.com']);
    expect((r.entity.destination.input as { before: string[] }).before).toEqual(['ana@example.com', 'bo@example.com']);
    expect(r.entity.destination.target.label).toContain('Add AE dee@example.com');
    await expect(ds.draftVdpUpdate({ body: { vdpSlug: 'acme-corp-1', op: 'set_vdp_owners', field: 'account_executives', value: 'bo@example.com' } } as never)).rejects.toMatchObject({ message: expect.stringContaining('already') });
  });

  it('add then remove on one VDP is ONE full-list draft; remove then add too; the old one is discarded', async () => {
    ds.vdpSnapshots().find((s) => s.slug === 'acme-corp-1')!.aes = [A, B];
    await ds.draftVdpUpdate({ body: { vdpSlug: 'acme-corp-1', op: 'set_vdp_owners', field: 'account_executives', value: 'dee@example.com' } } as never);
    const rem = await ds.removeVdpAe({ body: { vdpSlug: 'acme-corp-1', email: 'bo@example.com' } } as never);
    expect(value(rem)).toEqual(['ana@example.com', 'dee@example.com']);
    expect((await aeDrafts()).map((d) => d.id)).toEqual([rem.entity.draft.id]);
    // the other order: remove ana (a second removal folds), then add one more
    const add = await ds.draftVdpUpdate({ body: { vdpSlug: 'acme-corp-1', op: 'set_vdp_owners', field: 'account_executives', value: 'eve@example.com' } } as never);
    expect(value(add)).toEqual(['ana@example.com', 'dee@example.com', 'eve@example.com']);
    expect(add.entity.destination.target.label).toContain('to remove');
    expect((await aeDrafts()).map((d) => d.id)).toEqual([add.entity.draft.id]);
  });

  it('the last-AE guard holds across the fold: the added AE stays, so the original can go; the added one cannot be the only removal left empty', async () => {
    ds.vdpSnapshots().find((s) => s.slug === 'acme-corp-1')!.aes = [A];
    await expect(ds.removeVdpAe({ body: { vdpSlug: 'acme-corp-1', email: 'ana@example.com' } } as never)).rejects.toMatchObject({ message: 'A VDP needs one AE: add the new one first.' });
    await ds.draftVdpUpdate({ body: { vdpSlug: 'acme-corp-1', op: 'set_vdp_owners', field: 'account_executives', value: 'dee@example.com' } } as never);
    const r = await ds.removeVdpAe({ body: { vdpSlug: 'acme-corp-1', email: 'ana@example.com' } } as never);
    expect(value(r)).toEqual(['dee@example.com']);
    await expect(ds.removeVdpAe({ body: { vdpSlug: 'acme-corp-1', email: 'ana@example.com' } } as never)).rejects.toBeTruthy();
  });

  it('planAddAe refuses a bad email, an empty one and an unknown VDP', () => {
    const o = { snap: two, slug: 'acme', drafts: [], caps };
    expect(() => planAddAe({ ...o, emails: ['nope'] })).toThrow(/not an email/);
    expect(() => planAddAe({ ...o, emails: [' '] })).toThrow(/Type/);
    expect(() => planAddAe({ ...o, snap: undefined, emails: ['d@example.com'] })).toThrow();
  });
});
