/**
 * GET /needs and POST /needs/:id/decide on both DataSources (01 R1, D-86). A thin composition over the existing
 * DataSource methods, so the mock and the db build the same queue from the same reads, and a decision is the page's
 * own call:
 *
 *   listNeeds   the reads (triage, outbox, activity, DC suggestions, health, VDP, guide, open items, queue snoozes),
 *               each allowed to fail on its own → src/engines/needs composeNeeds (pure) → the payload
 *   decideNeed  list again, find the row, plan its verb (src/engines/needs/decide.ts), run that route's DataSource
 *               method with its parsed input; the envelope carries that method's auditId (Undo)
 *
 * No database or network access of its own (the mock imports this file). Nothing here sends: every dispatchable
 * route is a local, audited change (NeedDispatchRoute). A read or a provider that fails costs its rows only and logs
 * one `BUG.NEEDS_PROVIDER` line (ids and codes, never content: *tenet: Local data, privacy-safe logs*).
 */
import { PersonaFeature, routes, type DecideNeedRowResult, type VdpAssetCandidate, type NeedDispatchRoute, type NeedKind, type NeedRow, type NeedsPayload, type NeedsQuery, type OppRundown, type RouteInput, type RouteOutput } from '@/contract';
import { loggingProfile } from '@/engines/activity/persona';
import { utcOffsetMs } from '@/engines/activity/time';
import { composeNeeds, emptyByKind } from '@/engines/needs/compose';
import { planNeedDecision } from '@/engines/needs/decide';
import { annotateBatches } from '@/engines/needs/review';
import { reviewQueue, reviewTotals, withoutDuplicatedMissed, withoutDuplicatedVdpChanges } from '@/engines/needs/review-order';
import { org62ReviewRows } from '@/engines/needs/providers/org62-review';
import { vdpReviewRows } from '@/engines/needs/providers/vdp-review';
import { reviewEntries, timeReviewRows } from '@/engines/needs/providers/time-review';
import type { NeedsContext } from '@/engines/needs/types';
import { logger } from '@/lib/log';
import { featureActive, personaOf } from '@/personas';
import { AppError } from '@/server/errors';
import { logCanvasesOf } from '../log-canvases';
import type { DataSource } from '../types';

const log = logger('needs');

/** How far back live activity rows are read: the quarter so far and the weeks before it (14 weeks). */
const ACTIVITY_DAYS = 98;

/** The kinds each read feeds (a failed read marks them partial). */
const READ_KINDS = {
  triage: ['triage_guess', 'mapping_question', 'resolution_confirm'],
  outbox: ['outbox_draft', 'time_ready_to_log'],
  activity: ['time_ready_to_log'],
  dc: ['dc_suggestion'],
  health: ['spend_ask', 'setup_step'],
  vdp: ['vdp_change'],
  guide: ['setup_step'],
  items: ['reopen_review'],
  useCases: ['use_case_candidate'],
  decisions: [],
} as const satisfies Record<string, readonly NeedKind[]>;

type ReadKey = keyof typeof READ_KINDS;

const errName = (e: unknown) => (e instanceof AppError ? e.code : e instanceof Error ? e.name : 'error');

const dayOf = (ms: number, offsetMs: number) => new Date(ms + offsetMs).toISOString().slice(0, 10);

/** The context the providers read, from the DataSource's own reads. */
export async function gatherNeeds(ds: DataSource, now: Date): Promise<{ ctx: NeedsContext; failed: Set<NeedKind> }> {
  const settings = await ds.getSettings({} as RouteInput<'getSettings'>);
  const persona = personaOf(settings);
  const features = new Set(PersonaFeature.options.filter((f) => featureActive(persona, f)));
  const timeZone = settings.profile.timezone || 'UTC';
  const nowMs = now.getTime();
  let offset = 0;
  try {
    offset = utcOffsetMs(nowMs, timeZone);
  } catch {
    offset = 0;
  }
  const failed = new Set<NeedKind>();
  const read = async <T>(key: ReadKey, on: boolean, run: () => Promise<T>): Promise<T | undefined> => {
    if (!on) return undefined;
    try {
      return await run();
    } catch (e) {
      for (const k of READ_KINDS[key]) failed.add(k);
      log.warn({ code: 'BUG.NEEDS_PROVIDER', read: key, err: errName(e) }, 'needs: a read failed; its rows are left out');
      return undefined;
    }
  };
  const [triage, outbox, activity, dc, health, vdp, guide, items, decisions, useCases] = await Promise.all([
    read('triage', true, () => ds.getTriage({} as RouteInput<'getTriage'>)),
    read('outbox', true, () => ds.getOutbox({} as RouteInput<'getOutbox'>)),
    read('activity', features.has('activityLogging'), () => ds.getActivityLog({ query: { from: dayOf(nowMs - ACTIVITY_DAYS * 86_400_000, offset) } } as RouteInput<'getActivityLog'>)),
    read('dc', features.has('dealContributions'), () => ds.getDcSuggestions({} as RouteInput<'getDcSuggestions'>)),
    read('health', true, () => ds.getHealth({} as RouteInput<'getHealth'>)),
    read('vdp', features.has('vdp'), () => ds.getVdpCoverage({} as RouteInput<'getVdpCoverage'>)),
    read('guide', true, () => ds.getGuide({} as RouteInput<'getGuide'>)),
    read('items', true, () => ds.listItems({ query: { tab: 'all_open' } } as RouteInput<'listItems'>)),
    read('decisions', true, () => ds.listNeedDecisions({} as RouteInput<'listNeedDecisions'>)),
    read('useCases', features.has('vdp'), () => ds.getUseCaseCandidates({} as RouteInput<'getUseCaseCandidates'>)),
  ]);
  const ctx: NeedsContext = {
    nowMs,
    timeZone,
    utcOffsetMinutes: Math.round(offset / 60_000),
    features,
    taskTypeRequired: loggingProfile(persona).taskTypeRequired,
    triage,
    outbox,
    activity,
    dc,
    health,
    vdp,
    guide,
    items,
    useCases,
    decisions: decisions?.decisions,
    // C6: lane 3's batches for the queue's time row (no read of its own: the Outbox's items and the activity rows).
    // R3-8: the applied items too, so a finished batch still in Sending counts as the lane counts it.
    canvases: outbox && activity ? logCanvasesOf([...outbox.admin.items, ...outbox.admin.applied].map((i) => i.draft), activity.entries, now) : undefined,
    approveComplete: settings.time.logging.approveComplete,
  };
  return { ctx, failed };
}

/** How many review rows get a rundown read (the newest first); the rest keep the row's own engine suggestions. */
const RUNDOWN_ROWS = 40;
const RUNDOWN_PARALLEL = 4;

/** The rundown of each row that asks which opp (read-only; one failing read costs that row its extra alternates). */
async function rundownsFor(ds: DataSource, ctx: NeedsContext): Promise<Record<string, OppRundown>> {
  const ids = reviewEntries(ctx).filter((e) => !e.oppId && !e.internal).slice(0, RUNDOWN_ROWS).map((e) => e.id);
  const out: Record<string, OppRundown> = {};
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < ids.length; i = next++) {
      try {
        out[ids[i]!] = await ds.getOppRundown({ query: { entryId: ids[i]! } } as RouteInput<'getOppRundown'>);
      } catch (e) {
        log.warn({ code: 'BUG.NEEDS_PROVIDER', read: 'rundown', err: errName(e) }, 'needs: a rundown read failed; the row keeps its own suggestions');
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(RUNDOWN_PARALLEL, ids.length) }, worker));
  return out;
}

/** How many VDPs get a detail read for the asset candidates they are unsure of, and how many run together. */
const CANDIDATE_VDPS = 12;
const CANDIDATE_PARALLEL = 3;

/** The asset candidates the matcher is unsure of, for the VDPs that list some to confirm (read-only; one failing read costs that VDP its rows). */
async function vdpCandidatesFor(ds: DataSource, ctx: NeedsContext): Promise<VdpAssetCandidate[]> {
  const keys = (ctx.vdp?.vdps ?? []).filter((v) => v.scope === 'current' && v.steps.some((s) => s.kind === 'assets' && s.candidateIds.length)).map((v) => v.vdpSlug).slice(0, CANDIDATE_VDPS);
  const out: VdpAssetCandidate[] = [];
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < keys.length; i = next++) {
      try {
        out.push(...(await ds.getVdpDetail({ query: { key: keys[i]! } } as RouteInput<'getVdpDetail'>)).candidates.filter((c) => c.status === 'unsure'));
      } catch (e) {
        log.warn({ code: 'BUG.NEEDS_PROVIDER', read: 'vdpCandidates', err: errName(e) }, 'needs: a VDP detail read failed; its asset questions are left out');
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CANDIDATE_PARALLEL, keys.length) }, worker));
  return out;
}

/** The Daily Review's questions that only a review raises: D-104 one per activity row, the Org62 lane's three kinds, and D-106 the VDP lane's item rows. */
async function reviewRowsOf(ds: DataSource, ctx: NeedsContext): Promise<{ rows: NeedRow[]; covered: Set<string> }> {
  const rows: NeedRow[] = [];
  const covered = new Set<string>();
  if (ctx.features.has('activityLogging') && ctx.activity) rows.push(...timeReviewRows({ ...ctx, rundowns: await rundownsFor(ds, ctx) }));
  // Phase 2: the Org62 lane. Each read may fail alone (it costs its kind its rows, never the review)
  const safe = async <T>(read: string, on: boolean, run: () => Promise<T>): Promise<T | undefined> => {
    if (!on) return undefined;
    try {
      return await run();
    } catch (e) {
      log.warn({ code: 'BUG.NEEDS_PROVIDER', read, err: errName(e) }, 'needs: a review read failed; its rows are left out');
      return undefined;
    }
  };
  const [eventUpdates, missed] = await Promise.all([
    safe('eventUpdates', ctx.features.has('activityLogging'), () => ds.getEventUpdates({} as RouteInput<'getEventUpdates'>)),
    safe('missed', ctx.features.has('dealContributions'), () => ds.getMissed({} as RouteInput<'getMissed'>)),
  ]);
  rows.push(...org62ReviewRows({ ...ctx, eventUpdates, missed }));
  // Phase 3: the VDP lane. Accepting a row stages an Outbox item or saves a mapping; it never pushes
  if (ctx.features.has('vdp') && ctx.vdp) {
    const v = vdpReviewRows({ ...ctx, vdpCandidates: await vdpCandidatesFor(ds, ctx) });
    rows.push(...v.rows);
    for (const id of v.covered) covered.add(id);
  }
  return { rows, covered };
}

/**
 * GET /needs. With `scope` (D-104) the queue is the Daily Review: the standing rows plus one question per activity row
 * that cannot log without an answer (they replace the one aggregate time row), ranked (src/engines/needs/review-order)
 * with the seconds it takes. Without it, the queue is exactly what it was.
 */
export async function listNeedsVia(ds: DataSource, now: Date, query?: NeedsQuery): Promise<NeedsPayload> {
  const { ctx, failed } = await gatherNeeds(ds, now);
  const out = composeNeeds(ctx, undefined, {
    onError: (kind, e) => log.warn({ code: 'BUG.NEEDS_PROVIDER', kind, err: errName(e) }, 'needs: a provider threw; its rows are left out'),
  });
  const partial = [...new Set([...out.partial, ...failed])];
  const scope = query?.scope;
  if (!scope) return { ...out, partial };
  const { rows: extra, covered } = await reviewRowsOf(ds, ctx);
  // the time questions replace the one aggregate time row; a VDP with item questions loses its one-line company row
  const base = extra.length ? withoutDuplicatedMissed(withoutDuplicatedVdpChanges(out.rows.filter((r) => r.id !== 'time_ready_to_log:activity'), covered), extra) : out.rows;
  const rows = annotateBatches(reviewQueue([...base, ...extra], scope));
  const byKind = emptyByKind();
  for (const r of rows) byKind[r.kind] += 1;
  return { ...out, rows, total: rows.length, byKind, partial, ...reviewTotals(rows) };
}

const REVIEW_ID = /^(time_ready_to_log:|dc_suggestion:missed:|vdp_change:(identity|value|wrong|ae|asset|newco):)/;

type Dispatch = (input: unknown) => Promise<{ auditId?: string | null }>;

/** POST /needs/:id/decide: the row's verb through the existing route it names. */
export async function decideNeedRowVia(ds: DataSource, now: Date, input: RouteInput<'decideNeedRow'>): Promise<RouteOutput<'decideNeedRow'>> {
  let row = (await listNeedsVia(ds, now)).rows.find((r) => r.id === input.params.id);
  // a Daily Review question (one activity row, or the Org62 lane's) is not in the standing queue: rebuild the review and look there
  if (!row && REVIEW_ID.test(input.params.id)) row = (await reviewRowsOf(ds, (await gatherNeeds(ds, now)).ctx)).rows.find((r) => r.id === input.params.id);
  if (!row) throw new AppError('not_found', `Nothing waits on you as ${input.params.id} (it was decided, or it left the queue)`, { id: input.params.id });
  const p = planNeedDecision(row, input.body);
  if (!p.ok) throw new AppError(p.code, p.message);
  const { route, verb, input: raw } = p.plan;
  const dispatch = async (r: NeedDispatchRoute, input: { params: Record<string, string>; body: Record<string, unknown> }) => {
    const def = routes[r] as { params?: { parse: (v: unknown) => unknown }; body?: { parse: (v: unknown) => unknown } };
    const parsed: Record<string, unknown> = {};
    if (def.params) parsed.params = def.params.parse(input.params);
    if (def.body) parsed.body = def.body.parse(input.body);
    return ((ds[r] as unknown as Dispatch).bind(ds))(parsed);
  };
  // a grouped card (one VDP's missing values) stages one Outbox item per item, in order
  const res = await dispatch(route, raw);
  let auditId = res?.auditId ?? null;
  for (const c of p.plan.then) auditId = (await dispatch(c.route, c.input))?.auditId ?? auditId;
  const entity: DecideNeedRowResult = { row, verb: verb.id, route, undoable: verb.undoable && !!auditId && !p.plan.then.length };
  return { entity, auditId };
}
