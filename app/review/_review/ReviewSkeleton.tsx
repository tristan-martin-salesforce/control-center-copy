'use client';
/**
 * The Review's loading skeleton, data-free: the header band, the progress line and one card in the places they land,
 * so nothing jumps when /review loads (ReviewView draws the same card while its query loads).
 */
import { Skeleton } from '@/ui';

export function ReviewSkeleton() {
  return (
    <div className="flex h-full min-h-0 flex-col gap-4 px-6 pt-4 pb-4" data-state="loading" aria-busy>
      <Skeleton variant="line" className="w-80 max-w-full" />
      <Skeleton variant="line" className="w-full" />
      <Skeleton variant="card" className="mx-auto w-full max-w-3xl" />
    </div>
  );
}
