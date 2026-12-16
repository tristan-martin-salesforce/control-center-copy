'use client';
/**
 * "This also fixes N rows": after a time row is answered (an accept, a pick, or the inline picker), ask what else the
 * same answer fixes and hold the offer until the user applies it or moves on. Applying is one batch with one Undo (the
 * audit entry the route returns). A missing route means no offer (correction-types.ts); the pick itself is unaffected.
 */
import { useCallback, useRef, useState } from 'react';
import { api } from '@/client/api';
import { toast } from '@/client/toast';
import { errorText } from '@/lib/error-text';
import { applyCorrection, previewCorrection, type AlsoFix } from './correction-types';

export interface CorrectionOffer {
  entryId: string;
  oppId: string;
  alsoFixes: AlsoFix[];
}

export function useCorrectionOffer(onApplied?: () => void) {
  const [offer, setOffer] = useState<CorrectionOffer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  /** Ask what else `oppId` fixes for `entryId`; a non-empty answer becomes the offer (a newer ask wins). */
  const ask = useCallback(async (entryId: string, oppId: string) => {
    const mine = ++seq.current;
    const p = await previewCorrection({ entryId, oppId });
    if (mine !== seq.current) return;
    setError(null);
    setOffer(p.alsoFixes.length ? { entryId, oppId, alsoFixes: p.alsoFixes } : null);
  }, []);

  const dismiss = useCallback(() => {
    seq.current++;
    setOffer(null);
    setError(null);
  }, []);

  const apply = useCallback(async () => {
    if (!offer || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await applyCorrection({ entryId: offer.entryId, oppId: offer.oppId, alsoIds: offer.alsoFixes.map((x) => x.id) });
      const n = Math.max(r.applied - 1, 0); // the entry is first in `applied`; rows the server skipped are not counted
      const auditId = r.auditId ?? null;
      toast({
        key: 'review:correction',
        tone: 'success',
        title: n ? `Fixed ${n} more ${n === 1 ? 'row' : 'rows'}` : 'Saved. The other rows had changed, so none moved',
        body: 'One change: Undo puts them all back.',
        undo: auditId ? { run: async () => void (await api('undoAudit', { params: { id: auditId }, body: {} })) } : undefined,
      });
      setOffer(null);
      onApplied?.();
    } catch (e) {
      setError(errorText(e, 160));
    } finally {
      setBusy(false);
    }
  }, [offer, busy, onApplied]);

  return { offer, busy, error, ask, apply, dismiss };
}
