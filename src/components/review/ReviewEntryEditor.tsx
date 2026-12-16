'use client';
/**
 * E on a Review card: the opp picker inline (the Time page's own OppPicker), so a time question is answered without the
 * side panel. A pick saves through PATCH /activity/:id like every other pick (optimistic, audited, Undo in the toast),
 * then asks what else the same answer fixes (the "This also fixes N rows" offer). Rows that are not a time question
 * have no inline editor: the same key opens their Details.
 */
import { useMemo } from 'react';
import type { ActivityEntry } from '@/contract';
import { useApi } from '@/client/hooks';
import { usePromptWording } from '@/components/domain/ResultLinks';
import { useCachedFind } from '@/components/deals/panel-shell';
import { usePatchRows } from '@/components/time/bulk';
import { OppPicker } from '@/components/time/OppPicker';
import { fixPatch } from '@/components/time/path-derive';
import { Button, Skeleton } from '@/ui';
import { activityIdOf } from './correction-derive';
import { lookbackFrom } from './entry-derive';
import type { ReviewNeedRow } from './types';

/** The activity row behind a time question: from any cached Time read, else one read of the recent log. */
export function useReviewEntry(id: string | null): ActivityEntry | null {
  const cached = useCachedFind<ActivityEntry>('time', (data) => {
    const w = data as { entries?: ActivityEntry[] };
    return id && Array.isArray(w.entries) ? (w.entries.find((x) => x.id === id) ?? null) : null;
  });
  const from = useMemo(() => lookbackFrom(new Date()), []);
  const log = useApi('getActivityLog', { query: { from } }, { enabled: !!id && !cached, staleTime: 30_000 });
  return cached ?? (id ? (log.data?.entries.find((x) => x.id === id) ?? null) : null);
}

export function ReviewEntryEditor({ row, onClose, onAnswered, onOpenDetails }: { row: ReviewNeedRow; onClose: () => void; onAnswered: (entryId: string, oppId: string) => void; onOpenDetails: () => void }) {
  const id = activityIdOf(row);
  const entry = useReviewEntry(id);
  const wording = usePromptWording();
  const { one, busy } = usePatchRows();
  if (!id)
    return (
      <div className="flex items-center gap-3" data-testid="review-editor-none">
        <p className="min-w-0 flex-1 text-body text-muted">This one is edited in its details.</p>
        <Button size="sm" variant="secondary" onClick={onOpenDetails}>
          Open details
        </Button>
      </div>
    );
  if (!entry) return <Skeleton variant="block" className="h-9 w-full" />;
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="review-editor">
      <label className="text-caption font-bold text-muted" id={`pick-${row.id}`}>
        Which opportunity?
      </label>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span className="inline-flex w-full max-w-md min-w-0" data-testid="review-opp-picker">
          <OppPicker
            entry={entry}
            disabled={busy}
            placeholder="Pick an opp…"
            onPick={async (oppId, shown) => {
              if (!oppId) return;
              const ok = await one(entry, fixPatch(entry, { oppId }, wording.taskType), shown);
              if (ok) {
                onAnswered(entry.id, oppId);
                onClose();
              }
            }}
            onAdded={(e) => {
              if (e.oppId) onAnswered(e.id, e.oppId);
              onClose();
            }}
            onInternal={
              wording.internal
                ? async () => {
                    const ok = await one(entry, fixPatch(entry, { internal: true }, wording.taskType), { oppName: null, accountName: null });
                    if (ok) onClose();
                  }
                : undefined
            }
          />
        </span>
        <Button size="sm" variant="quiet" onClick={onOpenDetails}>
          Open details
        </Button>
        <Button size="sm" variant="quiet" onClick={onClose} kbd="esc">
          Close
        </Button>
      </div>
    </div>
  );
}
