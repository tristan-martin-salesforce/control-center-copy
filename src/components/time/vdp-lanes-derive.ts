/**
 * VDP as lanes (Daily Review phase 3, pure): Changes · Staged · Sending, from the same tree rows the push uses.
 *
 *   changes   companies as folded groups ("Acme · 5 to push · 1 needs you"), needs-you first; at most 4 open (the
 *             ?focus= node always one of them); per VDP one line per item, 8 then "Show N more"; a section label only
 *             above a section that holds more than one item
 *   staged    the items already in the Outbox, waiting for the one "Review & push N"
 *   sending   one line per push run; finished ones fold into "Finished this week: N pushes"
 */
import type { VdpCoveragePayload, VdpPushHistory, VdpPushHistoryRun, VdpPushRun } from '@/contract';
import { pushRunView } from './vdp-push-derive';
import { canPush, type TreeRow } from './vdp-tree-derive';

type Values = Readonly<Record<string, Readonly<Record<string, string>>>>;

export const MAX_OPEN_COMPANIES = 4;
export const ITEMS_SHOWN = 8;
export const RECENT_SHOWN = 5;

const stateOf = (r: Pick<TreeRow, 'step' | 'asset'>) => r.step?.state ?? r.asset?.state ?? 'todo';

export interface ChangeItem {
  row: TreeRow;
  /** Can go in a push now (it has a tick). */
  ready: boolean;
  /** Needs a value or a decision from me first. */
  needs: boolean;
}

export interface ChangeVdp {
  key: string;
  head: TreeRow;
  items: ChangeItem[];
  /** Items per section: a section label shows only where this is above 1. */
  sectionCounts: Record<string, number>;
}

export interface ChangeCompany {
  id: string;
  name: string;
  head: TreeRow;
  vdps: ChangeVdp[];
  toPush: number;
  needsYou: number;
  /** Every details key under it (the company's own and its VDPs'), for ?focus=. */
  keys: string[];
}

/** The counts of a folded header: "5 to push · 1 needs you". */
export function companyCounts(c: Pick<ChangeCompany, 'toPush' | 'needsYou'>): string {
  return [c.toPush ? `${c.toPush} to push` : null, c.needsYou ? `${c.needsYou} ${c.needsYou === 1 ? 'needs' : 'need'} you` : null].filter(Boolean).join(' · ') || 'nothing to push yet';
}

/** An item that is still a change: not staged, not waiting for VDP's next read, not applied. */
const isOpen = (r: TreeRow) => !!r.step || !!r.asset ? stateOf(r) === 'todo' || stateOf(r) === 'maybe_made' : false;

function classify(r: TreeRow, rows: readonly TreeRow[], values: Values): ChangeItem {
  const ready = canPush(r, rows, values);
  return { row: r, ready, needs: !ready && !r.disabled && r.step?.kind !== 'find_assets' };
}

/** Companies with what is still to do, needs-you first (then the tree's own order). */
export function changeGroups(rows: readonly TreeRow[], values: Values = {}): ChangeCompany[] {
  const out: ChangeCompany[] = [];
  let co: ChangeCompany | null = null;
  let vdp: ChangeVdp | null = null;
  const add = (to: ChangeVdp, r: TreeRow, front = false) => {
    const it = classify(r, rows, values);
    if (front) to.items.unshift(it);
    else to.items.push(it);
    if (r.section) to.sectionCounts[r.section] = (to.sectionCounts[r.section] ?? 0) + 1;
  };
  for (const r of rows) {
    if (r.kind === 'company') {
      const head = r;
      // a company with no VDP yet: its create item sits under a stand-in group named for the company
      co = { id: r.id, name: r.title, head, vdps: [], toPush: 0, needsYou: 0, keys: [r.detailsKey] };
      vdp = null;
      out.push(co);
    } else if (r.kind === 'vdp' && co) {
      vdp = { key: r.detailsKey, head: r, items: [], sectionCounts: {} };
      co.vdps.push(vdp);
      co.keys.push(r.detailsKey);
      if (r.key && isOpen(r)) add(vdp, r);
    } else if ((r.kind === 'item' || r.kind === 'child') && vdp && isOpen(r)) add(vdp, r);
  }
  for (const c of out) {
    // the create-company item belongs to the company's first VDP line group (it is pushed first)
    if (c.head.key && isOpen(c.head)) {
      const first = c.vdps[0];
      if (first) add(first, c.head, true);
    }
    for (const v of c.vdps) {
      v.items.sort((a, b) => Number(b.needs) - Number(a.needs));
      c.toPush += v.items.filter((i) => i.ready).length;
      c.needsYou += v.items.filter((i) => i.needs).length;
    }
  }
  return out.filter((c) => c.vdps.some((v) => v.items.length)).sort((a, b) => b.needsYou - a.needsYou);
}

/**
 * Which companies are open: the ones the user toggled, else the first MAX (needs-you first, the list is already in
 * that order). A ?focus= node always opens its company, even beyond the cap.
 */
export function openCompanies(groups: readonly ChangeCompany[], toggled: Readonly<Record<string, boolean>> = {}, focus: string | null = null): Set<string> {
  const open = new Set<string>();
  for (const g of groups) if (toggled[g.id] ?? (open.size < MAX_OPEN_COMPANIES && g.toPush + g.needsYou > 0)) open.add(g.id);
  // a default-open company that lost its slot to a toggled one is not re-added: the cap holds for the defaults only
  if (focus) {
    const f = groups.find((g) => g.keys.includes(focus));
    if (f && toggled[f.id] !== false) open.add(f.id);
  }
  return open;
}

/** One VDP's lines: the first ITEMS_SHOWN (or all), and how many are folded. */
export function visibleItems<T>(items: readonly T[], all: boolean, limit = ITEMS_SHOWN): { shown: T[]; hidden: number } {
  if (all || items.length <= limit) return { shown: [...items], hidden: 0 };
  return { shown: items.slice(0, limit), hidden: items.length - limit };
}

/** The label above an item: only the first of a section that holds more than one item. */
export const showSectionLabel = (v: Pick<ChangeVdp, 'sectionCounts'>, section: TreeRow['section'], prev: TreeRow['section'] | undefined): boolean => !!section && section !== prev && (v.sectionCounts[section] ?? 0) > 1;

/** The ticked count that "Stage N ticked" stages (what a push would send, not the ones it needs first). */
export const stageLabel = (n: number) => `Stage ${n} ticked`;

/** Staged: the items already in the Outbox for VDP, in tree order. */
export const stagedRows = (rows: readonly TreeRow[]): TreeRow[] => rows.filter((r) => !!r.key && (r.kind === 'item' || r.kind === 'child' || r.kind === 'vdp' || r.kind === 'company') && stateOf(r) === 'staged');

export const reviewPushLabel = (n: number) => `Review & push ${n}`;

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface PushLine {
  id: string;
  at: string;
  title: string;
  /** "done 23 of 31" */
  progress: string;
  state: VdpPushHistoryRun['state'];
  failed: number;
  /** The one thing to do next (the failure's one fix, or what the run is doing). */
  next: string;
  failures: VdpPushHistoryRun['failures'];
}

export interface SendingModel {
  /** Running and needs-a-fix pushes, newest first: always shown. */
  lines: PushLine[];
  /** Done pushes: folded under "Finished this week". */
  finished: PushLine[];
  finishedThisWeek: number;
  failed: number;
}

const lineOfHistory = (r: VdpPushHistoryRun): PushLine => ({
  id: r.id,
  at: r.at,
  title: r.title,
  progress: `done ${r.counts.done} of ${r.counts.total}`,
  state: r.state,
  failed: r.counts.failed,
  next: r.state === 'running' ? 'Pushing: you can leave' : r.state === 'needs_fix' ? (r.failures[0]?.error ?? 'Open it to fix what failed') : 'Done',
  failures: r.failures,
});

/** The push history the page shows when the server does not send `pushHistory` yet: derived from the recent runs. */
export function historyFromRuns(runs: readonly VdpPushRun[]): VdpPushHistory {
  const mapped = runs.map<VdpPushHistoryRun>((r) => {
    const v = pushRunView(r);
    const failures = v.problems.map((n) => ({ itemKey: n.key, title: n.title, error: n.detail ?? (n.state === 'skipped' ? 'Not pushed: an item it needs failed first' : 'Failed') }));
    const state: VdpPushHistoryRun['state'] = v.active ? 'running' : failures.length || r.state === 'stopped' ? 'needs_fix' : 'done';
    const noun = r.nodes.length;
    return { id: r.id, at: r.at, title: `${r.dryRun ? 'Dry run' : 'Push'} · ${noun} ${noun === 1 ? 'item' : 'items'}`, counts: { total: v.total, done: v.done - failures.length, failed: failures.length, skipped: r.nodes.filter((n) => n.state === 'skipped').length, waiting: v.active ? Math.max(v.total - v.done, 0) : 0 }, state, dryRun: r.dryRun, failures };
  });
  const week = Date.now() - 7 * 86_400_000;
  return { runs: mapped, finishedThisWeek: mapped.filter((m) => m.state === 'done' && Date.parse(m.at) >= week).length };
}

export function sendingModel(cov: Pick<VdpCoveragePayload, 'pushes'>): SendingModel {
  const h = (cov as Partial<Pick<VdpCoveragePayload, 'pushHistory'>>).pushHistory ?? historyFromRuns(cov.pushes);
  const lines = h.runs.filter((r) => r.state !== 'done').map(lineOfHistory);
  const finished = h.runs.filter((r) => r.state === 'done').map(lineOfHistory);
  return { lines, finished, finishedThisWeek: Math.max(h.finishedThisWeek, 0), failed: lines.reduce((n, l) => n + l.failed, 0) };
}

/** Autopilot's "Applied automatically": the newest RECENT_SHOWN, then "Show all N". */
export const foldRecent = <T>(entries: readonly T[], all: boolean): { shown: T[]; hidden: number } => visibleItems(entries, all, RECENT_SHOWN);
