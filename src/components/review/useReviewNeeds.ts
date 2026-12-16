'use client';
/**
 * The Daily Review's data: GET /needs with `scope` (the review slice), live-followed like every Needs surface, and
 * the one decision call (POST /needs/:id/decide with a verb and, for a pick, `choiceId`). Rows without the new
 * fields still come through (types.ts, model.ts fall back to title, why and verbs).
 */
import { useCallback, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { NeedVerbId, RouteClientInput } from '@/contract';
import { api, queryKey } from '@/client/api';
import { useApi } from '@/client/hooks';
import { SAFETY_NET_MS, useLiveFollow } from '@/client/live';
import { NEEDS_LIVE_TOPICS } from '@/components/needs/useNeeds';
import { REVIEW_SCOPE, reviewableRows } from './model';
import type { ReviewNeedRow } from './types';

const INPUT: RouteClientInput<'listNeeds'> = { query: { scope: REVIEW_SCOPE } };

export function useReviewNeeds(opts: { enabled?: boolean } = {}) {
  const enabled = opts.enabled ?? true;
  const q = useApi('listNeeds', INPUT, { staleTime: 15_000, refetchInterval: SAFETY_NET_MS, enabled });
  useLiveFollow(queryKey('listNeeds', INPUT), NEEDS_LIVE_TOPICS, enabled);
  const rows = useMemo(() => (q.data ? reviewableRows(q.data.rows) : undefined), [q.data]);
  return { q, rows };
}

/** The decision call and the cache refresh the review uses. */
export function useReviewCalls() {
  const qc = useQueryClient();
  const decide = useCallback(
    async (row: ReviewNeedRow, body: { verb: NeedVerbId; choiceId?: string; values?: Record<string, string> }) => {
      const r = await api('decideNeedRow', { params: { id: row.id }, body });
      return { auditId: r.auditId ?? null };
    },
    [],
  );
  const undoAudit = useCallback((id: string) => api('undoAudit', { params: { id }, body: {} }), []);
  const refetch = useCallback(() => void qc.invalidateQueries({ queryKey: ['home'] }), [qc]);
  return useMemo(() => ({ decide, undoAudit, refetch }), [decide, undoAudit, refetch]);
}
