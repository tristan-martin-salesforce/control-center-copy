'use client';
/**
 * One decision, one frame (the Daily Review's card). Content per kind, the frame always the same:
 *
 *   [Kind]  Account · Opp
 *   The one-line question
 *   ┌ evidence: label · detail (links are links; a duration is read-only) ┐
 *   ✦ AI  The app suggests X because Y · Sure
 *   [1 Choice one] [2 Choice two] [3 Choice three]
 *
 * The verb bar (A accept · 1-3 pick · E edit · S later · X not mine · Z undo · J/K skip · O open) is the kit
 * ReviewQueue's footer, so the keys are the same on every drain. All derivation is in ./model.ts.
 */
import { ConfidenceWord, Icon, Kbd, StatePill, type ConfidenceValue } from '@/ui';
import { TintChip, type ReviewCardContext } from '@/components/kit';
import { DecisionInputs } from './DecisionInputs';
import { inputsOf } from './inputs-derive';
import { cardOf, DURATION_LABEL, whenText } from './model';
import type { ReviewEvidence, ReviewNeedRow } from './types';

const CONFIDENCE: Record<'sure' | 'likely' | 'unsure', ConfidenceValue> = { sure: 'sure', likely: 'likely', unsure: 'guess' };

export function DecisionCard({ row, ctx, typed, onType }: { row: ReviewNeedRow; ctx: ReviewCardContext; typed?: Readonly<Record<string, string>>; onType?: (field: string, value: string) => void }) {
  const c = cardOf(row);
  const inputs = inputsOf(row);
  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="review-need" data-item-id={row.id}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <StatePill tone={c.tone} label={c.kindLabel} size="xs" />
        {c.where ? <span className="min-w-0 truncate text-body text-muted">{c.where}</span> : null}
        {row.batchKey && row.batchWhy ? <span className="ml-auto text-caption text-muted">{row.batchWhy}</span> : null}
      </div>
      <h3 className="text-title font-bold text-fg-heading" id={`q-${row.id}`}>
        {c.question}
      </h3>
      {c.evidence.length ? <Evidence items={c.evidence} /> : null}
      {c.suggestion ? (
        <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-body text-fg" data-testid="review-suggestion">
          <TintChip tint="ai" />
          <span className="min-w-0">
            The app suggests <b className="font-bold text-fg-heading">{c.suggestion.label}</b> because {c.suggestion.why}
          </span>
          <span aria-hidden className="text-muted">
            ·
          </span>
          <ConfidenceWord value={CONFIDENCE[c.suggestion.confidence]} />
        </p>
      ) : row.confidence ? (
        <p className="flex items-center gap-2 text-body text-muted">
          Confidence <ConfidenceWord value={row.confidence === 'guess' ? 'guess' : row.confidence} />
        </p>
      ) : null}
      {inputs.length ? <DecisionInputs rowId={row.id} inputs={inputs} typed={typed} onType={onType ?? (() => {})} /> : null}
      {c.choices.length ? (
        <div role="group" aria-label="Choices" className="flex flex-wrap gap-2" data-testid="review-choices">
          {c.choices.map((ch, i) => (
            <button
              key={ch.id}
              type="button"
              onClick={() => ctx.pick(ch.id)}
              data-choice={ch.id}
              className="inline-flex min-h-9 max-w-full items-center gap-2 rounded-md border border-line-strong bg-surface px-3 py-1.5 text-left text-body font-bold text-fg hover:bg-surface-muted focus-visible:shadow-focus focus-visible:outline-none"
            >
              <Kbd>{String(i + 1)}</Kbd>
              <span className="min-w-0">
                {ch.label}
                {ch.detail ? <span className="block text-caption font-normal text-muted">{ch.detail}</span> : null}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Evidence kinds whose detail is someone's words (a Slack message, a mail line, what was said in a meeting). */
const QUOTED: ReadonlySet<string> = new Set(['slack', 'mail', 'meeting']);

function Evidence({ items }: { items: readonly ReviewEvidence[] }) {
  return (
    <dl className="m-0 divide-y divide-line rounded-md border border-line bg-surface-sunken px-3" data-testid="review-evidence">
      {items.map((e, i) => (
        <div key={`${e.label}:${i}`} className="grid grid-cols-[minmax(4.5rem,7rem)_minmax(0,1fr)] gap-3 py-2">
          {e.detail || e.url ? (
            <>
              <dt className="pt-0.5 text-caption text-muted">{e.label}</dt>
              <dd className="m-0 min-w-0 text-body text-fg" data-kind={e.kind}>
                <EvidenceBody e={e} />
              </dd>
            </>
          ) : (
            // a fact that is only a name (a session, a calendar entry): the name is the content
            <dd className="col-span-2 m-0 min-w-0 text-body text-fg" data-kind={e.kind}>
              {e.label}
              {whenText(e.at) ? <span className="ml-2 text-caption text-muted">{whenText(e.at)}</span> : null}
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

function EvidenceBody({ e }: { e: ReviewEvidence }) {
  const text = e.detail ?? (e.url ? e.label : '');
  const when = e.label === DURATION_LABEL ? null : whenText(e.at);
  const body = e.url ? (
    <a href={e.url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full items-center gap-1 rounded-sm font-bold text-link hover:underline focus-visible:shadow-focus focus-visible:outline-none">
      <Icon name="new_window" size="xs" />
      <span className="min-w-0 truncate">{text}</span>
    </a>
  ) : QUOTED.has(e.kind) && e.detail ? (
    <blockquote className="m-0 italic">{text}</blockquote>
  ) : e.label === DURATION_LABEL ? (
    <span className="tabular-nums" data-readonly="">
      {text}
    </span>
  ) : (
    <span>{text}</span>
  );
  return (
    <>
      {body}
      {when ? <span className="ml-2 text-caption text-muted">{when}</span> : null}
    </>
  );
}
