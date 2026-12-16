/**
 * The correction routes (D-104 Phase 2):
 *
 *   previewCorrection  GET  { entryId, oppId }           → { alsoFixes: [{ id, title, date, hours, why }] }
 *   applyCorrection    POST { entryId, oppId, alsoIds }  → one change set with one audit entry (Undo)
 */
import { api } from '@/client/api';
import type { AlsoFixRow, ApplyCorrectionRequest, CorrectionPreview } from '@/contract';

export type AlsoFix = AlsoFixRow;
export type { CorrectionPreview };

export interface CorrectionInput {
  entryId: string;
  oppId: string;
}

export interface CorrectionApplied {
  auditId: string | null;
  applied: number;
  skipped: number;
}

/** Which other rows would the same answer fix? Never throws; a failed read means none. */
export async function previewCorrection(input: CorrectionInput): Promise<CorrectionPreview> {
  try {
    const r = await api('previewCorrection', { query: input });
    return { alsoFixes: r.alsoFixes };
  } catch {
    return { alsoFixes: [] };
  }
}

/** Apply the answer to the entry and `alsoIds` as one change set. Throws when it did not go through. */
export async function applyCorrection(input: ApplyCorrectionRequest): Promise<CorrectionApplied> {
  const r = await api('applyCorrection', { body: input });
  return { auditId: r.auditId, applied: r.entity.applied.length, skipped: r.entity.skipped.length };
}
