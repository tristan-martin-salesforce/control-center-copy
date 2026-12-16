'use client';
/**
 * The end screen's "Stage N rows · H h as one batch": the Ready lane's own state and staging (useReadyLog), fed the
 * same way Activity ▸ To log feeds it, so the count, the hours, the re-check and the one staged batch are the lane's,
 * not a copy. Staging only drafts a batch for the user's Apply; nothing is sent from here (D-47).
 * Mounted only when the review is finished (it reads the quarter).
 */
import { useCallback, useMemo } from 'react';
import type { ActivityEntry } from '@/contract';
import { api } from '@/client/api';
import { useApi } from '@/client/hooks';
import { usePersona } from '@/client/persona';
import { q4Range } from '@/components/time/derive';
import { useQuarterPath } from '@/components/time/quarter-hooks';
import { useReadyLog } from '@/components/time/use-ready-log';
import { featureActive } from '@/personas/gates';

export function useStageHandoff() {
  const persona = usePersona();
  const vdpOn = featureActive(persona, 'vdp');
  const { cur, rows, path, wording } = useQuarterPath();
  const ucs = useApi('getUseCaseLandings', undefined, { enabled: vdpOn });
  const ups = useApi('getEventUpdates', undefined);
  const readyUcs = useMemo(() => (vdpOn ? (ucs.data?.items ?? []).filter((x) => x.ready) : []), [vdpOn, ucs.data]);
  const readyUps = useMemo(() => (ups.data?.updates ?? []).filter((u) => u.state !== 'dismissed'), [ups.data]);
  const byId = useMemo(() => new Map(rows.map((e) => [e.id, e] as const)), [rows]);
  const ready = useMemo(() => (path?.readyIds ?? []).map((id) => byId.get(id)).filter((e): e is ActivityEntry => !!e).sort((a, b) => a.start.localeCompare(b.start)), [path?.readyIds, byId]);
  const loadFresh = useCallback(async () => {
    if (!cur.data) return rows as ActivityEntry[];
    return (await api('getActivityLog', { query: q4Range(cur.data) })).entries;
  }, [cur.data, rows]);
  const log = useReadyLog({ ready, useCases: readyUcs, updates: readyUps, timeRows: rows, taskTypeRequired: wording.taskType, loadFresh });
  return { log, loaded: !!path };
}
