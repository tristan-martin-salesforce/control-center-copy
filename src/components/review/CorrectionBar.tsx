'use client';
/**
 * The "This also fixes N rows" offer under the Review header: the rows the same answer would fix, one line each with
 * why, and one button that applies them all as one batch (one Undo). Local only; nothing is sent (*tenet: Nothing
 * leaves without approval*). Words come from ./correction-derive.ts.
 */
import { Button } from '@/ui';
import { alsoLine, alsoRowText, applyLabel, sharedWhy } from './correction-derive';
import type { CorrectionOffer } from './useCorrectionOffer';

export function CorrectionBar({ offer, busy, error, onApply, onDismiss }: { offer: CorrectionOffer; busy: boolean; error: string | null; onApply: () => void; onDismiss: () => void }) {
  const rows = offer.alsoFixes;
  const why = sharedWhy(rows);
  return (
    <section className="mx-auto w-full max-w-3xl px-6 pt-3" aria-label="Also fixes" data-testid="review-also">
      <div className="rounded-lg border border-line bg-surface p-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h3 className="text-body font-bold text-fg-heading">{alsoLine(rows.length)}</h3>
          {why ? <span className="min-w-0 text-body text-muted">{why}</span> : null}
          <span className="ml-auto flex items-center gap-2">
            <Button size="sm" variant="primary" disabled={busy} loading={busy} onClick={onApply} data-testid="review-also-apply">
              {applyLabel(rows.length)}
            </Button>
            <Button size="sm" variant="quiet" disabled={busy} onClick={onDismiss} data-testid="review-also-dismiss">
              Not now
            </Button>
          </span>
        </div>
        <ul className="mt-2 max-h-40 space-y-1 overflow-auto text-body text-fg" data-testid="review-also-rows">
          {rows.map((r) => (
            <li key={r.id} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className="min-w-0 truncate">{alsoRowText(r)}</span>
              {!why && r.why ? <span className="text-caption text-muted">{r.why}</span> : null}
            </li>
          ))}
        </ul>
        {error ? (
          <p role="alert" className="mt-2 text-body text-danger-700" data-testid="review-also-error">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
