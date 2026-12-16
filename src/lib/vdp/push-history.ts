/**
 * D-106: the Sending lane's push history (pure): the pushes the coverage payload already carries (`VdpPushRun`, the
 * worker's record of each "Push N to VDP"), read as one row each: how it is going, how many items ended how, and the
 * failures with their errors so the lane can say what to fix. Derived on read, stored nowhere.
 *
 *   running    its worker is still going (queued or running)
 *   needs_fix  an item failed, or the push stopped (a restart, a deploy, its time limit) with items left unpushed
 *   done       every item ended applied (read back) or recorded by a dry run
 *
 * `finishedThisWeek` counts the pushes that ended `done` in the 7 days up to `nowMs` (a rolling week: the lane never
 * needs the user's time zone for it).
 */
import type { VdpPushHistory, VdpPushHistoryRun, VdpPushRun } from '@/contract';

const WEEK_MS = 7 * 86_400_000;

/** "Acme and 2 more · 12 items" (· dry run): the push in a line, from its items' companies. */
export function pushTitleOf(run: Pick<VdpPushRun, 'nodes' | 'dryRun'>): string {
  const companies = [...new Set(run.nodes.map((n) => n.companyName).filter(Boolean))];
  const who = companies.length === 0 ? 'VDP push' : companies.length === 1 ? companies[0]! : `${companies[0]} and ${companies.length - 1} more`;
  const n = run.nodes.length;
  return `${who} · ${n} ${n === 1 ? 'item' : 'items'}${run.dryRun ? ' · dry run' : ''}`;
}

export function pushHistoryRunOf(run: VdpPushRun): VdpPushHistoryRun {
  const count = (...states: string[]) => run.nodes.filter((n) => states.includes(n.state)).length;
  const failed = count('failed');
  const skipped = count('skipped');
  const waiting = count('queued', 'running');
  const open = run.state === 'queued' || run.state === 'running';
  // a stopped push left whatever was still queued or running unpushed
  const state: VdpPushHistoryRun['state'] = open ? 'running' : failed || skipped || (run.state === 'stopped' && waiting) ? 'needs_fix' : 'done';
  return {
    id: run.id,
    at: run.at,
    title: pushTitleOf(run),
    counts: { total: run.nodes.length, done: count('applied', 'dry_run'), failed, skipped, waiting },
    state,
    dryRun: run.dryRun,
    failures: run.nodes.filter((n) => n.state === 'failed').map((n) => ({ itemKey: n.key, title: n.title, error: n.detail?.trim() || 'It failed; the Outbox item has the reason' })),
  };
}

/** The recent pushes (newest first, as given) as the lane reads them, and how many finished `done` this week. */
export function derivePushHistory(runs: readonly VdpPushRun[], nowMs: number): VdpPushHistory {
  const rows = runs.map((r) => ({ run: r, row: pushHistoryRunOf(r) }));
  const finishedThisWeek = rows.filter(({ run, row }) => row.state === 'done' && nowMs - Date.parse(run.finishedAt ?? run.at) < WEEK_MS).length;
  return { runs: rows.map((x) => x.row), finishedThisWeek };
}
