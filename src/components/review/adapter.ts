/**
 * The Daily Review's verbs as a kit ReviewAdapter, pure wiring (tested in tests/review/adapter.test.ts). Every verb
 * is POST /needs/:id/decide (the Needs queue's own decision path), so a card decided here is the page's decision too.
 * Nothing here sends: the routes it reaches stage, stage-and-undo, or dismiss (*tenet: Nothing leaves without approval*).
 *
 *   a  the row's primary verb      1-3  `pick`: a choice's verb with its choiceId      s  Later      x  Not mine / reject
 *   "like it"  each row's own primary verb, one batch, one Undo (every row's audit id)
 */
import type { NeedVerbId } from '@/contract';
import type { ReviewAdapter, ReviewVerb } from '@/components/kit';
import { reviewVerbs } from '@/components/needs/model';
import { missingInputs, valuesToSend } from './inputs-derive';
import { choicesOf, openTargetOf } from './model';
import type { ReviewNeedRow } from './types';

export interface ReviewAdapterDeps {
  decide: (row: ReviewNeedRow, body: { verb: NeedVerbId; choiceId?: string; values?: Record<string, string> }) => Promise<{ auditId: string | null }>;
  undoAudit: (auditId: string) => Promise<unknown>;
  refetch: () => void;
  /** `o`: the row's details in the side panel (or its source). */
  open?: (row: ReviewNeedRow) => void;
  /** `e`: the existing editor for the row. */
  edit?: (row: ReviewNeedRow) => void;
  /** After an accept or a pick landed: the row and the choice (the "also fixes N rows" offer reads it). */
  onAnswered?: (row: ReviewNeedRow, choiceId?: string) => void;
  /** What you typed in a row's input fields (D-106); Accept sends it as `values` and waits for the required ones. */
  typedOf?: (row: ReviewNeedRow) => Readonly<Record<string, string>> | undefined;
}

const VERB_KEY = { approve: 'approve', snooze: 'snooze', dismiss: 'dismiss' } as const;

export function reviewAdapter(deps: ReviewAdapterDeps, audits: Map<string, string>): ReviewAdapter<ReviewNeedRow> {
  const run = async (row: ReviewNeedRow, body: { verb: NeedVerbId; choiceId?: string; values?: Record<string, string> }) => {
    const r = await deps.decide(row, body);
    if (r.auditId) audits.set(row.id, r.auditId);
  };
  const via = (pick: ReviewVerb) => async (row: ReviewNeedRow) => {
    const v = reviewVerbs(row)[VERB_KEY[pick]];
    if (!v) throw new Error(`${row.title} has no ${pick} here`);
    const values = pick === 'approve' ? valuesToSend(row, deps.typedOf?.(row)) : undefined;
    await run(row, values ? { verb: v.id, values } : { verb: v.id });
    deps.refetch();
    if (pick === 'approve') deps.onAnswered?.(row);
  };
  return {
    approve: via('approve'),
    snooze: via('snooze'),
    dismiss: via('dismiss'),
    pick: async (row, choiceId) => {
      const c = choicesOf(row).find((x) => x.id === choiceId);
      if (!c) throw new Error(`That choice is no longer offered for ${row.title}`);
      await run(row, { verb: c.verb as NeedVerbId, choiceId });
      deps.refetch();
      deps.onAnswered?.(row, choiceId);
    },
    batchLike: async (rows) => {
      const results = await Promise.allSettled(
        rows.map((row) => {
          const v = reviewVerbs(row).approve;
          const values = valuesToSend(row, deps.typedOf?.(row));
          return v && !missingInputs(row, deps.typedOf?.(row)).length ? run(row, values ? { verb: v.id, values } : { verb: v.id }) : Promise.reject(new Error(`${row.title} has no accept here`));
        }),
      );
      deps.refetch();
      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed) throw new Error(`${failed} of ${rows.length} did not go through. The others are done; Undo reverts them.`);
    },
    open: deps.open,
    edit: deps.edit,
    openable: (row) => openTargetOf(row) !== null,
    can: (verb, row) => !!reviewVerbs(row)[VERB_KEY[verb]] && (verb !== 'approve' || !missingInputs(row, deps.typedOf?.(row)).length),
    labelFor: (verb, row) => reviewVerbs(row)[VERB_KEY[verb]]?.label,
    undo: async ({ items }) => {
      const ids = items.map((i) => audits.get(i.id)).filter((x): x is string => !!x);
      await Promise.all(ids.map((id) => deps.undoAudit(id)));
      for (const i of items) audits.delete(i.id);
      deps.refetch();
    },
    labels: { approve: 'Accept', snooze: 'Later', dismiss: 'Not mine' },
    past: { approve: 'Decided', snooze: 'Put off', dismiss: 'Set aside' },
  };
}
