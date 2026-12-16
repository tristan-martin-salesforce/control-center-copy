/**
 * The settled-rows read (GET /time/settled, D-104 Phase 2):
 *
 *   looksRight  rows the app is sure about: ids, count, hours, and one sentence on why
 *   internal    internal work the app can approve as it is: ids, count, hours, and the same by day
 *
 * `fetchSettled` turns a failed read into `null`, so To log shows no "look right" lines and nothing else changes.
 * Approving the rows is POST /time/settled/approve (`approveSettled`): one change set, re-validated on the server.
 */
import { api } from '@/client/api';
import type { RouteOutput } from '@/contract';

export type SettledRows = RouteOutput<'getSettledRows'>;
export type SettledDay = SettledRows['internal']['byDay'][number];
export type ApprovedSettled = RouteOutput<'approveActivities'>;

/** The settled rows, or `null` when the read fails (To log then shows no lines). */
export async function fetchSettled(): Promise<SettledRows | null> {
  try {
    return await api('getSettledRows');
  } catch {
    return null;
  }
}

/** Approve these settled rows (those that still are) as ONE undoable change set. Throws when it did not go through. */
export const approveSettled = (ids: readonly string[]): Promise<ApprovedSettled> => api('approveActivities', { body: { ids: [...ids] } });
