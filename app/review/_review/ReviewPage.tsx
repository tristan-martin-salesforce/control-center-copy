'use client';
/**
 * /review: the Daily Review page (docs/UX.md "Review"). A thin route entry over src/components/review/ReviewView,
 * like the other `app/<route>/_<route>/` pages; the client router loads it (app/(app)/ClientRouter.tsx).
 */
import { ReviewView } from '@/components/review/ReviewView';
import { PanelBoundary } from '@/ui';

export function ReviewPage() {
  return (
    <PanelBoundary name="review">
      <ReviewView />
    </PanelBoundary>
  );
}
