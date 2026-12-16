'use client';
/** The settled rows read (settled-types.ts), under the `time` topic so a Time change refreshes it. */
import { useQuery } from '@tanstack/react-query';
import { fetchSettled } from './settled-types';

export function useSettledRows(enabled = true) {
  return useQuery({ queryKey: ['time', 'settled'], queryFn: fetchSettled, enabled, staleTime: 15_000, retry: false });
}
