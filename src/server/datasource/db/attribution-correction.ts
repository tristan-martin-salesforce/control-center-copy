/**
 * The db's "this also fixes N rows" (D-104, Phase 2): the pure plan (src/engines/attribution/correction.ts) over the
 * read model's rows, with the same context the Time rows' suggestions use. Read only.
 */
import type { CorrectionPreview } from '@/contract';
import { planCorrection } from '@/engines/attribution/correction';
import { canvasHolds, markCanvasHolds } from '@/lib/canvas/payload';
import type { SuggestContext } from '@/lib/time-suggest';
import { notFound } from '@/server/errors';
import type { ReadModel } from './model';

export function previewCorrectionOf(m: ReadModel, ctx: SuggestContext, entryId: string, oppId: string, now: Date): CorrectionPreview {
  const entry = m.get('activity', entryId);
  if (!entry) throw notFound('Activity entry', entryId);
  if (!m.get('opps', oppId)) throw notFound('Opportunity', oppId);
  const rows = markCanvasHolds(m.all('activity'), canvasHolds(m.all('drafts')));
  return { alsoFixes: planCorrection({ entry, oppId, rows, ctx, now: now.toISOString(), internalOk: !!ctx.internalActivity, newId: (k) => `preview:${k.kind}:${k.pattern}` }).also };
}
