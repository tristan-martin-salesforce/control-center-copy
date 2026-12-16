/** The first day (YYYY-MM-DD, UTC) of the window a Review card looks back through for the activity row it asks about. */
export const LOOKBACK_DAYS = 120;

export function lookbackFrom(now: Date, days = LOOKBACK_DAYS): string {
  return new Date(now.getTime() - days * 86_400_000).toISOString().slice(0, 10);
}
