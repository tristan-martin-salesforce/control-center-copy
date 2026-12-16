/**
 * D-106 Remove AE against Postgres 17: `removeVdpAe` stages ONE `vdp.set_vdp_owners` draft row (the live AE list minus
 * one email, guarded on it, the TA not sent), audited; a dry-run dispatch records the exact payload and calls nothing;
 * a second removal folds into the first (the old row is discarded with a reason); the last AE and a repeat are refused;
 * rejecting the draft is the undo (the AE list is the mirror's, untouched). Nothing real is called.
 *
 * Own database: control_center_vdpae_<CC_TEST_DB_SUFFIX>, dropped and recreated per run. Placeholder fixtures only.
 */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { freshDb, pgAvailable } from '../../support/pg';

import { routes, type ActionDestination, type Seed } from '../../../src/contract';
import { parseGetVdp } from '../../../src/connectors/vdp/parse';
import { createDb, type DbHandle } from '../../../src/db/client';
import { runMigrations } from '../../../src/db/migrate';
import type { VdpSnapshot } from '../../../src/lib/vdp/types';
import { DbDataSource } from '../../../src/server/datasource/db';
import { seedFromMock } from '../../../src/server/datasource/db/from-mock';
import { interimRanker } from '../../../src/server/datasource/db/rank';
import { ensureExtractor, loadSeedIntoDb } from '../../../src/server/datasource/db/seed';
import { saveVdpMirror } from '../../../src/server/datasource/db/store/vdp';
import { createMockDataSource } from '../../../src/server/datasource/mock';
import { SHIPPED_VDP_TOOLS } from '../../../src/mock/vdp';
import { AE_FOLDED_REASON } from '../../../src/server/vdp/owners-remove';
import { fixture } from '../../vdp/helpers';

const SUFFIX = (process.env.CC_TEST_DB_SUFFIX ?? 'main').toLowerCase().replace(/[^a-z0-9]/g, '') || 'main';
const NAME = `control_center_vdpae_${SUFFIX}`;
const URL_ = `postgres://localhost:5432/${NAME}`;
const PG = pgAvailable && process.env.CC_VDP_DB !== '0';

const ONE = 'ae.placeholder@example.com';
const TWO = 'two.placeholder@example.com';
const THREE = 'three.placeholder@example.com';
const SLUG = 'acme-fy27-q4';

let handle: DbHandle;
let ds: DbDataSource;
let userId: string;
let now: Date;
let acme: VdpSnapshot;

const remove = (email: string, slug = SLUG) => ds.removeVdpAe({ body: { vdpSlug: slug, email } } as never);
const status = async (id: string) => (await handle.db.execute<{ status: string; reject_reason: string | null }>(sql`select status::text as status, reject_reason from drafts where id = ${id}`)).rows[0]!;
const valueOf = (d: { destination: unknown }) => (d.destination as { input: { value: string[] } }).input.value;

beforeAll(async () => {
  if (!PG) return;
  if (!/^control_center_vdpae_[a-z0-9]+$/.test(NAME)) throw new Error(`refusing database ${NAME}`);
  await freshDb(NAME);
  await runMigrations({ url: URL_, log: () => {} });
  handle = createDb({ url: URL_, max: 5, applicationName: 'vdp-remove-ae-test' });
  const mock = createMockDataSource({ autoplay: false, delays: { enrichMs: 1e8, stepMs: 1e8, chatTokenMs: 0, verifyMs: 1e8, reevalMs: 1e8 } });
  mock.clock.freeze(new Date(mock.loaded.seed.meta.asOf));
  mock.resetStore();
  now = mock.now();
  const s = seedFromMock(mock);
  const seed: Seed = s.seed;
  const res = await loadSeedIntoDb(seed, { db: handle.db, rankedAt: s.rankedAt, reset: false });
  mock.dispose();
  userId = res.userId;
  await ensureExtractor(handle.db);
  ds = new DbDataSource({ handle, url: URL_, userId, clock: { now: () => now }, ranker: interimRanker });
  const base = parseGetVdp(fixture('get_vdp_acme'))!;
  acme = { ...base, aes: [{ email: ONE, name: 'AE Placeholder', placeholder: false }, { email: TWO, name: 'Two Placeholder', placeholder: false }, { email: THREE, name: 'Three Placeholder', placeholder: false }] };
  const info = { tools: SHIPPED_VDP_TOOLS, deliverableTypes: null, companies: [], readAt: now.toISOString() };
  await saveVdpMirror(handle.db, userId, { snapshots: [acme], complete: true, readAt: now.toISOString(), server: info });
});

afterAll(async () => {
  if (!PG) return;
  await ds?.dispose();
  await handle?.close();
});

describe.runIf(PG)('Remove AE (db)', () => {
  it('the coverage lists who the VDP has (name and email), and the payload still validates with pushHistory', async () => {
    const cov = await ds.getVdpCoverage({} as never);
    expect(routes.getVdpCoverage.response.safeParse(cov).success).toBe(true);
    expect(cov.vdps.find((v) => v.vdpSlug === SLUG)!.summary!.people.aes.map((p) => p.email)).toEqual([ONE, TWO, THREE]);
    expect(cov.pushHistory).toEqual({ runs: [], finishedThisWeek: 0 });
  });

  let first: Awaited<ReturnType<typeof remove>>;

  it('stages ONE set_vdp_owners draft: the live AE list minus the email, guarded on it, audited; nothing is sent', async () => {
    first = await remove(THREE);
    expect(routes.removeVdpAe.response.safeParse(first).success).toBe(true);
    const d = first.entity.draft;
    expect(d).toMatchObject({ status: 'ready', mode: 'send', destination: { kind: 'action', action: 'vdp.set_vdp_owners', input: { vdpSlug: SLUG, field: 'account_executives', before: [ONE, TWO, THREE], value: [ONE, TWO] } } });
    expect(first.entity.destination.target.label).toContain('Remove AE Three Placeholder');
    expect(first.auditId).toBeTruthy();
    const row = await handle.db.execute<{ channel: string; action_type: string; payload: ActionDestination }>(sql`select channel, action_type, payload from drafts where id = ${d.id}`);
    expect(row.rows[0]).toMatchObject({ channel: 'vdp', payload: { action: 'vdp.set_vdp_owners', input: { itemKey: `${SLUG}:owners:ae:remove` } } });
    const p = await ds.previewDraft({ params: { id: d.id }, body: { mode: 'send' } });
    expect(p.payload).toMatchObject({ tool: 'set_vdp_owners', args: { vdp_id: acme.id, account_executives: [ONE, TWO] } });
    expect(JSON.stringify((p.payload as { args: unknown }).args)).not.toContain('technical_architects');
    // dry run (the default): the exact payload is recorded, no job reaches the outbox
    const r = await ds.dispatchDraft({ params: { id: d.id }, body: { ifVersion: p.version, mode: 'send', confirmToken: p.confirmToken } });
    expect(r).toMatchObject({ dryRun: true, attempt: { dryRun: true, outcome: 'rendered' } });
    const jobs = await handle.db.execute<{ n: number }>(sql`select count(*)::int as n from jobs where kind = 'outbox.dispatch' and payload->>'draftId' = ${d.id}`);
    expect(jobs.rows[0]!.n).toBe(0);
  });

  it('a read does not withdraw it, and the same person twice is refused', async () => {
    expect(await ds.withdrawGoneVdpDrafts()).toEqual([]);
    expect((await status(first.entity.draft.id)).status).not.toBe('discarded');
    await expect(remove(THREE)).rejects.toThrow(/staged already/);
  });

  it('a second removal folds into one full-list draft; the first row is discarded with the reason; the last AE is refused', async () => {
    const second = await remove(TWO);
    expect(valueOf(second.entity.draft)).toEqual([ONE]);
    expect((second.entity.draft.destination as unknown as { input: { before: string[] } }).input.before).toEqual([ONE, TWO, THREE]);
    expect(await status(first.entity.draft.id)).toEqual({ status: 'discarded', reject_reason: AE_FOLDED_REASON });
    await expect(remove(ONE)).rejects.toThrow('A VDP needs one AE: add the new one first.');
    await expect(remove('nobody@example.com')).rejects.toThrow(/not listed as an AE/);
    await expect(remove(ONE, 'no-such-vdp')).rejects.toThrow(/not found|No such|VDP/i);
    first = second;
  });

  it('undo = reject the staged draft: it leaves the Outbox, the mirror’s AEs are untouched, and the removal can be staged again', async () => {
    await ds.rejectDraft({ params: { id: first.entity.draft.id }, body: {} } as never);
    expect((await status(first.entity.draft.id)).status).toBe('rejected');
    const cov = await ds.getVdpCoverage({} as never);
    expect(cov.vdps.find((v) => v.vdpSlug === SLUG)!.summary!.people.aes.map((p) => p.email)).toEqual([ONE, TWO, THREE]);
    const again = await remove(TWO);
    expect(valueOf(again.entity.draft)).toEqual([ONE, THREE]);
  });
});
