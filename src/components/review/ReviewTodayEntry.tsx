'use client';
/**
 * Home's way into the Daily Review: one filled button, "Review today · 23 · ~7 min", over the same rows /review walks
 * (useReviewNeeds). Nothing when nothing needs a decision. It only navigates; it decides nothing.
 */
import { navigate } from '@/components/shell/router';
import { Button } from '@/ui';
import { reviewCount, reviewTodayLabel } from './model';
import { useReviewNeeds } from './useReviewNeeds';

export function ReviewTodayEntry({ className }: { className?: string }) {
  const { rows } = useReviewNeeds();
  if (!reviewCount(rows)) return null;
  return (
    <Button variant="primary" size="sm" className={className} onClick={() => navigate('/review')} data-testid="review-today-open" title="One decision at a time. Nothing is sent until you Apply or Push.">
      {reviewTodayLabel(rows ?? [])}
    </Button>
  );
}
