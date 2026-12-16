'use client';
/**
 * The review's end: after "That's everything" two hand-offs, each of which only stages a draft.
 *   Stage N rows · H h as one batch   the Ready lane's own staging (use-ready-log.ts), a batch for your Apply
 *   N VDP items ready · Review & push  the VDP view, where you see each change before Push
 * "Nothing is sent until you Apply or Push" is said in plain words under them (*tenet: Nothing leaves without approval*).
 */
import { useApi } from '@/client/hooks';
import { usePersona } from '@/client/persona';
import { AppLink } from '@/components/shell/AppLink';
import { hrefForView } from '@/components/time/views';
import { featureActive } from '@/personas/gates';
import { Button, cn } from '@/ui';
import { backfillText, NOTHING_SENT, stageText, vdpText } from './end-derive';
import { useStageHandoff } from './useStageHandoff';

const CARD = 'flex min-w-0 flex-1 basis-64 flex-col gap-1 rounded-lg border p-4 text-left focus-visible:shadow-focus focus-visible:outline-none';

/** `backfill`: the older VDP items still waiting, and how to start them (absent or 0: nothing is said). */
export function ReviewEnd({ backfill }: { backfill?: { count: number; onStart: () => void } }) {
  const persona = usePersona();
  const { log, loaded } = useStageHandoff();
  const today = useApi('getToday');
  const vdpOn = featureActive(persona, 'vdp');
  const vdp = today.data?.navCounts.adminBySurface.vdp ?? 0;
  const dcs = log.extras.filter((x) => x.kind === 'dc' && log.checked.has(x.id)).length;
  const stage = stageText({ count: log.button.count, hours: log.button.hours, dcs, loaded });
  const v = vdpText(vdp);
  const older = backfillText(backfill?.count ?? 0);
  return (
    <div className="mt-4 flex w-full flex-col items-center gap-3" data-testid="review-handoffs">
      {log.result ? (
        <p role="status" className="max-w-xl text-body text-fg" data-testid="review-staged">
          <b className="font-bold text-fg-heading">Staged as one batch.</b> It waits for your Apply under Sending.{' '}
          <AppLink href={hrefForView('log', persona)} className="font-bold text-link hover:underline">
            Open Activity
          </AppLink>
        </p>
      ) : null}
      {log.notice ? (
        <p role="alert" className="max-w-xl text-body text-danger-700">
          {log.notice}
        </p>
      ) : null}
      {older && backfill ? (
        <div className={cn(CARD, 'w-full max-w-2xl flex-none basis-auto border-line bg-surface')} data-testid="review-backfill">
          <span className="text-body-lg font-bold text-fg-heading">{older.title}</span>
          <span className="text-caption text-muted">{older.sub}</span>
          <Button variant="secondary" size="sm" className="mt-2 self-start" onClick={backfill.onStart} data-testid="review-backfill-start">
            Start backfill
          </Button>
        </div>
      ) : null}
      <div className="flex w-full max-w-2xl flex-wrap justify-center gap-3">
        <div className={cn(CARD, 'border-line bg-surface')}>
          <span className="text-body-lg font-bold text-fg-heading">{stage.title}</span>
          <span className="text-caption text-muted">{stage.sub}</span>
          <Button variant="primary" size="sm" className="mt-2 self-start" disabled={stage.disabled || !!log.result} loading={log.busy} onClick={() => void log.logThese()} data-testid="review-stage">
            Stage batch
          </Button>
        </div>
        {vdpOn ? (
          <AppLink href={hrefForView('vdp', persona)} className={cn(CARD, 'border-line bg-surface hover:bg-surface-muted')} data-testid="review-vdp-link">
            <span className="text-body-lg font-bold text-fg-heading">{v.title}</span>
            <span className="text-caption text-muted">{v.sub}</span>
          </AppLink>
        ) : null}
      </div>
      <p className="max-w-xl text-caption text-muted">{NOTHING_SENT}</p>
    </div>
  );
}
