/**
 * The fields a review question lets you type before you accept it (D-106 `NeedRow.inputs`): the effective value of each
 * (what you typed, else the app's suggestion), what blocks Accept (a required one that is empty) and what Accept sends
 * as `values`. Pure; the card draws, the adapter sends.
 */
import type { NeedInput } from '@/contract';
import type { ReviewNeedRow } from './types';

/** What you typed per row (row id → wire field → text). A field you never touched is absent, so its suggestion shows. */
export type TypedValues = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The key a field's typed text and its decide `values` use: a grouped card's field is `item::field`, else the field name. */
export const keyOf = (input: Pick<NeedInput, 'field' | 'item'>): string => (input.item ? `${input.item}::${input.field}` : input.field);

export const inputsOf = (row: Pick<ReviewNeedRow, 'inputs'>): readonly NeedInput[] => row.inputs ?? [];

/** One field's value now: what you typed (even cleared), else its suggestion, else empty. */
export const valueOf = (input: NeedInput, typed: Readonly<Record<string, string>> | undefined): string => typed?.[keyOf(input)] ?? input.suggested ?? '';

/** The labels of the required fields that are still empty: Accept stays off until this is empty. */
export function missingInputs(row: Pick<ReviewNeedRow, 'inputs'>, typed: Readonly<Record<string, string>> | undefined): string[] {
  return inputsOf(row)
    .filter((i) => i.required && !valueOf(i, typed).trim())
    .map((i) => i.label);
}

/** `values` for the decide call: every non-empty field (a row without inputs sends none, so its call is unchanged). */
export function valuesToSend(row: Pick<ReviewNeedRow, 'inputs'>, typed: Readonly<Record<string, string>> | undefined): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const i of inputsOf(row)) {
    const v = valueOf(i, typed).trim();
    if (v) out[keyOf(i)] = v;
  }
  return Object.keys(out).length ? out : undefined;
}
