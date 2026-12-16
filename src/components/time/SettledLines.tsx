'use client';
/**
 * The top of To log, calm: at most two lines over the lanes.
 *
 *   ▸ 42 rows look right                                   [Approve all]    (why on hover; click opens the rows)
 *   ▸ 2.5 h internal work                                  [Approve]        (click opens it by day)
 *
 * Approving is POST /time/settled/approve: one change set (the server re-checks each row is still settled), one toast,
 * one Undo. Nothing leaves the app
 * (*tenet: Nothing leaves without approval*: approving a row only makes it ready for the batch you Apply). The data is
 * GET /time/settled (settled-types.ts); without the route the lines are absent. Words: ./settled-derive.ts.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type ReactNode } from 'react';
import { api } from '@/client/api';
import { toast } from '@/client/toast';
import { errorText } from '@/lib/error-text';
import type { ActivityEntry } from '@/contract';
import { Button } from '@/ui';
import { approvedTitle, dayLine, internalLine, looksRightLine, settledView } from './settled-derive';
import { approveSettled } from './settled-types';
import { useSettledRows } from './use-settled';

const rowText = (e: ActivityEntry) => `${e.date} · ${e.description || 'Activity row'} · ${Math.round(e.durationH * 100) / 100} h`;

function Line({ id, label, hint, open, onToggle, action, children }: { id: string; label: string; hint?: string; open: boolean; onToggle: () => void; action: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-0 border-b border-line last:border-b-0" data-testid={`settled-${id}`}>
      <div className="flex min-w-0 items-center gap-3 px-4 py-2">
        <button type="button" aria-expanded={open} onClick={onToggle} title={hint} data-testid={`settled-${id}-toggle`} className="inline-flex min-w-0 items-center gap-1.5 rounded-sm text-left text-body font-bold text-fg-heading tabular-nums hover:underline focus-visible:shadow-focus focus-visible:outline-none">
          <span aria-hidden className="w-3 text-muted">
            {open ? '▾' : '▸'}
          </span>
          <span className="min-w-0 truncate">{label}</span>
        </button>
        <span className="ml-auto shrink-0">{action}</span>
      </div>
      {open ? (
        <div className="px-4 pb-3 pl-11 text-body text-fg" data-testid={`settled-${id}-detail`}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

export function SettledLines({ rows }: { rows: readonly ActivityEntry[] }) {
  const settled = useSettledRows();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const byId = useMemo(() => new Map(rows.map((e) => [e.id, e] as const)), [rows]);
  const view = useMemo(() => settledView(settled.data, byId), [settled.data, byId]);
  const [open, setOpen] = useState<'looks-right' | 'internal' | null>(null);
  if (!view.looksRight && !view.internal) return null;

  const approve = async (what: 'looks-right' | 'internal', list: readonly ActivityEntry[]) => {
    if (busy || !list.length) return;
    setBusy(true);
    try {
      const r = await approveSettled(list.map((e) => e.id));
      const k = r.entity.approved.length;
      const left = r.entity.skipped.length;
      const auditId = r.auditId;
      if (k)
        toast({
          key: `time:settled-${what}`,
          tone: 'success',
          title: approvedTitle(what, k),
          body: `${left ? `${left} changed since and were left as they were. ` : ''}Undo puts them all back. Nothing is logged until you Apply a batch.`,
          undo: auditId ? { run: async () => void (await api('undoAudit', { params: { id: auditId }, body: {} })) } : undefined,
        });
      else toast({ key: `time:settled-${what}-none`, tone: 'info', title: 'Nothing to approve', body: 'Those rows changed since the list was read. They are back in the queue.' });
    } catch (e) {
      toast({ key: `time:settled-${what}-err`, tone: 'error', durationMs: null, title: "Couldn't approve those rows", body: `${errorText(e, 160)} Nothing was changed.` });
    } finally {
      void qc.invalidateQueries({ queryKey: ['time'] });
      setBusy(false);
    }
  };
  const toggle = (k: 'looks-right' | 'internal') => setOpen((cur) => (cur === k ? null : k));
  const lr = view.looksRight;
  const inr = view.internal;
  return (
    <section aria-label="Rows that need no decision" data-testid="settled-lines" className="min-w-0 rounded-lg border border-line bg-surface">
      {lr ? (
        <Line
          id="looks-right"
          label={looksRightLine(lr.n)}
          hint={lr.why || undefined}
          open={open === 'looks-right'}
          onToggle={() => toggle('looks-right')}
          action={
            <Button size="sm" variant="secondary" disabled={busy || !lr.rows.length} loading={busy} onClick={() => void approve('looks-right', lr.rows)} data-testid="settled-looks-right-approve">
              Approve all
            </Button>
          }
        >
          {lr.why ? <p className="mb-2 text-muted">{lr.why}</p> : null}
          <ul className="max-h-56 space-y-0.5 overflow-auto" data-testid="settled-looks-right-rows">
            {lr.rows.map((e) => (
              <li key={e.id} className="truncate">
                {rowText(e)}
              </li>
            ))}
          </ul>
        </Line>
      ) : null}
      {inr ? (
        <Line
          id="internal"
          label={internalLine(inr.hours)}
          open={open === 'internal'}
          onToggle={() => toggle('internal')}
          action={
            <Button size="sm" variant="secondary" disabled={busy || !inr.rows.length} loading={busy} onClick={() => void approve('internal', inr.rows)} data-testid="settled-internal-approve">
              Approve
            </Button>
          }
        >
          <ul className="space-y-0.5" data-testid="settled-internal-days">
            {inr.byDay.map((d) => (
              <li key={d.day}>{dayLine(d)}</li>
            ))}
          </ul>
        </Line>
      ) : null}
    </section>
  );
}
