'use client';
/**
 * VDP ▸ Changes ▸ one VDP's People line: its AEs as chips, each with a × Remove (an Outbox draft you push like any
 * change, with an Undo toast), and "+ Add AE" (the typed email, added to the list the VDP will have after what is staged: one
 * full-list Outbox item, folded with a staged removal). × is disabled on the last AE: a VDP needs one at all times.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type ApiError as ApiErrorT } from '@/client/api';
import { toast } from '@/client/toast';
import { Button } from '@/ui';
import { errorText } from '@/lib/error-text';
import { LAST_AE_REASON, type VdpPerson } from './vdp-people';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const aeText = (p: VdpPerson) => p.name?.trim() || p.email;

export function VdpPeople({ vdpKey, aes, disabledReason }: { vdpKey: string; aes: readonly VdpPerson[]; disabledReason?: string | null }) {
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState('');
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['outbox'] });
    void qc.invalidateQueries({ queryKey: ['deals'] });
  };
  // the removal is a draft (no audit entry to undo): Undo rejects it, so nothing of it stays in the Outbox
  const undoRemove = async (draftId: string) => {
    await api('rejectDraft', { params: { id: draftId }, body: {} });
    refresh();
  };
  const remove = useMutation({
    mutationFn: (p: VdpPerson) => api('removeVdpAe', { body: { vdpSlug: vdpKey, email: p.email } }),
    onSuccess: (r, p) => {
      refresh();
      toast({ key: `vdp-ae-${vdpKey}`, tone: 'info', title: `${aeText(p)} will come off this VDP`, body: 'Staged: it goes with your next push. Nothing is sent yet.', undo: { run: () => undoRemove(r.entity.draft.id) } });
    },
    onError: (e: ApiErrorT) => toast({ key: `vdp-ae-${vdpKey}`, tone: 'error', title: "Couldn't remove the AE", body: errorText(e, 200) }),
  });
  const add = useMutation({
    mutationFn: (v: string) => api('draftVdpUpdate', { body: { vdpSlug: vdpKey, op: 'set_vdp_owners', field: 'account_executives', value: v } }),
    onSuccess: () => {
      refresh();
      setAdding(false);
      setEmail('');
      toast({ key: `vdp-ae-${vdpKey}`, tone: 'success', title: 'AE staged', body: 'It shows in Staged: review it, then push.' });
    },
    onError: (e: ApiErrorT) => toast({ key: `vdp-ae-${vdpKey}`, tone: 'error', title: "Couldn't stage the AE", body: errorText(e, 200) }),
  });
  const last = aes.length <= 1;
  const valid = EMAIL.test(email.trim());
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-caption" data-testid="vdp-people" data-vdp={vdpKey}>
      <span className="font-bold text-muted">People</span>
      <span className="text-muted">AE</span>
      {aes.length ? (
        aes.map((p) => (
          <span key={p.email} className="inline-flex min-w-0 items-center gap-1 rounded-full border border-line bg-surface-sunken py-0.5 pr-0.5 pl-2.5 text-fg" data-testid="vdp-ae-chip">
            <span className="min-w-0 truncate" title={p.email}>
              {aeText(p)}
            </span>
            <button
              type="button"
              className="inline-flex size-6 items-center justify-center rounded-full text-muted hover:bg-surface hover:text-fg focus-visible:shadow-focus focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
              aria-label={`Remove ${aeText(p)}`}
              title={last ? LAST_AE_REASON : disabledReason ?? `Remove ${aeText(p)} from this VDP`}
              disabled={last || remove.isPending || !!disabledReason}
              onClick={() => remove.mutate(p)}
              data-testid="vdp-ae-remove"
            >
              <span aria-hidden>×</span>
            </button>
          </span>
        ))
      ) : (
        <span className="text-muted">none</span>
      )}
      {adding ? (
        <form
          className="inline-flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) add.mutate(email.trim());
          }}
        >
          <input autoFocus type="email" aria-label="New AE's email" placeholder="AE email" className="h-8 w-44 min-w-0 rounded-md border border-line bg-surface px-2 text-body text-fg" value={email} onChange={(e) => setEmail(e.target.value)} />
          <Button size="sm" variant="secondary" type="submit" disabled={!valid} loading={add.isPending}>
            Stage
          </Button>
          <Button size="sm" variant="quiet" type="button" onClick={() => setAdding(false)}>
            Cancel
          </Button>
        </form>
      ) : (
        <button type="button" className="font-bold text-link hover:underline focus-visible:shadow-focus focus-visible:outline-none" onClick={() => setAdding(true)} data-testid="vdp-ae-add">
          + Add AE
        </button>
      )}
    </div>
  );
}
