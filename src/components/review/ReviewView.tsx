'use client';
/**
 * Review (the Daily Review): the day's decisions one at a time, as the kit's ReviewQueue over the Needs queue's review
 * slice. Tabs Everything · Time · Org62 · VDP (with counts) choose which rows you walk; each tab is its own pass.
 *
 *   Everything 23 · Time 14 · Org62 6 · VDP 3
 *   Daily review                 4 of 23 · ~7 min left  ▰▰▰▱▱▱▱▱▱▱▱▱
 *   ┌ DecisionCard ───────────────────────────────────────────────────┐
 *   └─────────────────────────────────────────────────────────────────┘
 *   a Accept · 1-3 Pick · e Edit (the opp picker inline) · s Later · x Not mine · z Undo · k Back · j Skip · o Open
 *   "Apply to the N like it" (rows that share a batch key) lists them and why before one batch is applied
 *
 * Nothing is sent from here: a decision is a Needs decision (POST /needs/:id/decide), staged and undoable. Live
 * updates never reshuffle: new rows join the end, the card you are on stays (review-queue-model.ts).
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { ReviewQueue, PageHeader } from '@/components/kit';
import { useRightPanel } from '@/components/shell/panel';
import { navigate } from '@/components/shell/router';
import { Button, Skeleton, PanelError, type TabItem } from '@/ui';
import { reviewAdapter } from './adapter';
import { CorrectionBar } from './CorrectionBar';
import { activityIdOf, oppIdOfDecision } from './correction-derive';
import { DecisionCard } from './DecisionCard';
import type { TypedValues } from './inputs-derive';
import { backfillLabel, backfillRows, choicesOf, describeLike, hrefForTab, likeRows, likeWhy, minutesLeft, minutesLeftText, openTargetOf, reviewCount, REVIEW_TABS, rowsInTab, tabCounts, tabFromQuery, todayRows } from './model';
import { ReviewEntryEditor } from './ReviewEntryEditor';
import { ReviewEnd } from './ReviewEnd';
import type { ReviewNeedRow, ReviewTab } from './types';
import { useCorrectionOffer } from './useCorrectionOffer';
import { useReviewCalls, useReviewNeeds } from './useReviewNeeds';

export function ReviewView() {
  const { q, rows } = useReviewNeeds();
  const calls = useReviewCalls();
  const panel = useRightPanel();
  // the tab lives in the URL (?tab=org62), so a reload or a shared link lands on the same pass
  const tab = tabFromQuery(useSearchParams()?.get('tab'));
  const setTab = useCallback((t: ReviewTab) => navigate(hrefForTab(t), { replace: true }), []);
  const correction = useCorrectionOffer();
  const { ask } = correction;
  const audits = useRef(new Map<string, string>()).current;

  const open = useMemo(
    () => (row: ReviewNeedRow) => {
      const t = openTargetOf(row);
      if (t?.to === 'panel') panel.openDetails(t.entity);
      else if (t?.to === 'href') navigate(t.href);
      else if (t?.to === 'url') window.open(t.url, '_blank', 'noopener,noreferrer');
    },
    [panel],
  );
  const answered = useCallback(
    (row: ReviewNeedRow, choiceId?: string) => {
      const entryId = activityIdOf(row);
      const oppId = oppIdOfDecision(row, choiceId);
      if (entryId && oppId) void ask(entryId, oppId);
    },
    [ask],
  );
  // the backfill pass (older VDP items) is its own walk, started on purpose; it resets with the tab
  const [backfillTab, setBackfillTab] = useState<ReviewTab | null>(null);
  const [typed, setTyped] = useState<TypedValues>({});
  const type = useCallback((rowId: string, field: string, value: string) => setTyped((t) => ({ ...t, [rowId]: { ...t[rowId], [field]: value } })), []);
  const adapter = useMemo(() => reviewAdapter({ ...calls, open, edit: open, onAnswered: answered, typedOf: (row) => typed[row.id] }, audits), [calls, open, audits, answered, typed]);

  if (q.isError && !rows) return <PanelError title="The review couldn’t load" error={q.error} onRetry={() => void q.refetch()} compact />;
  if (!rows) return <Skeleton variant="block" className="m-6 h-96" />;

  const counts = tabCounts(rows);
  const tabs: TabItem<ReviewTab>[] = REVIEW_TABS.map((t) => ({ value: t.value, label: t.label, count: counts[t.value] }));
  const inTab = rowsInTab(rows, tab);
  const older = backfillRows(inTab);
  const onBackfill = backfillTab === tab && older.length > 0;
  const items = onBackfill ? older : todayRows(inTab);
  const today = reviewCount(rows);
  const olderAll = backfillRows(rows).length;
  const sentence = today || olderAll ? `${today} ${today === 1 ? 'decision' : 'decisions'} today, about ${minutesLeft(todayRows(rows))} min.${olderAll ? ` ${backfillLabel(olderAll)} wait behind them.` : ''} Nothing is sent until you Apply or Push.` : 'Nothing needs a decision right now.';
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="review-page">
      <PageHeader route="review" titleIn="topbar" sentence={sentence} tabs={tabs} tab={tab} onTab={setTab} />
      {correction.offer ? <CorrectionBar offer={correction.offer} busy={correction.busy} error={correction.error} onApply={() => void correction.apply()} onDismiss={correction.dismiss} /> : null}
      {older.length ? (
        <div className="flex flex-wrap items-center gap-3 border-b border-line bg-surface-sunken px-6 py-2 text-body text-muted" data-testid="review-backfill-bar">
          <span className="font-bold text-fg-heading">{backfillLabel(older.length)}</span>
          <span>{onBackfill ? 'You are walking the backfill.' : 'After today’s. Start them when you want, or skip.'}</span>
          <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setBackfillTab(onBackfill ? null : tab)} data-testid="review-backfill-toggle">
            {onBackfill ? 'Back to today’s' : 'Start backfill'}
          </Button>
        </div>
      ) : null}
      <ReviewQueue<ReviewNeedRow>
        key={`${tab}:${onBackfill}`}
        title={onBackfill ? backfillLabel(older.length) : 'Daily review'}
        items={items}
        adapter={adapter}
        choicesOf={choicesOf}
        like={{ of: likeRows, describe: describeLike, why: likeWhy }}
        meta={minutesLeftText}
        renderCard={(row, ctx) => <DecisionCard row={row} ctx={ctx} typed={typed[row.id]} onType={(f, v) => type(row.id, f, v)} />}
        renderEditor={(row, close) => <ReviewEntryEditor row={row} onClose={close} onAnswered={ask} onOpenDetails={() => open(row)} />}
        renderDone={() => <ReviewEnd backfill={!onBackfill && older.length ? { count: older.length, onStart: () => setBackfillTab(tab) } : undefined} />}
        onExit={() => navigate('/')}
        className="flex-1"
      />
    </div>
  );
}
