'use client';
/**
 * The fields a review question asks you to fill (a VDP item's inputs): a select for an enum, a textarea for a long
 * text, a line otherwise; the app's suggestion is the prefill. A required one that is empty keeps Accept off (the card's
 * `a` and button read `missingInputs`). The queue's keys ignore typing in a field (its EDITABLE guard).
 */
import type { NeedInput } from '@/contract';
import { keyOf, valueOf } from './inputs-derive';

const FIELD = 'w-full min-w-0 rounded-md border border-line bg-surface px-2 py-1.5 text-body text-fg focus-visible:shadow-focus focus-visible:outline-none';

export function DecisionInputs({ rowId, inputs, typed, onType }: { rowId: string; inputs: readonly NeedInput[]; typed: Readonly<Record<string, string>> | undefined; onType: (field: string, value: string) => void }) {
  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="review-inputs">
      {inputs.map((i) => {
        const key = keyOf(i);
        const id = `in-${rowId}-${key}`;
        const value = valueOf(i, typed);
        const empty = i.required && !value.trim();
        return (
          <div key={key} className="flex min-w-0 flex-col gap-1">
            <label htmlFor={id} className="text-caption font-bold text-muted">
              {i.label}
              {i.required ? <span aria-hidden> *</span> : null}
            </label>
            {i.options.length ? (
              <select id={id} className={FIELD} value={value} required={i.required} aria-invalid={empty || undefined} onChange={(e) => onType(key, e.target.value)} data-field={key}>
                {!value || !i.options.includes(value) ? <option value={value}>{value || 'Pick one'}</option> : null}
                {i.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : i.multiline ? (
              <textarea id={id} rows={3} className={FIELD} value={value} required={i.required} aria-invalid={empty || undefined} onChange={(e) => onType(key, e.target.value)} data-field={key} />
            ) : (
              <input id={id} type="text" className={FIELD} value={value} required={i.required} aria-invalid={empty || undefined} onChange={(e) => onType(key, e.target.value)} data-field={key} />
            )}
          </div>
        );
      })}
    </div>
  );
}
