/**
 * D-106 review inputs: the effective value (typed, else suggested), what blocks Accept (a required field left empty),
 * and what Accept sends as `values` through the adapter. A row without inputs decides exactly as before.
 */
import { describe, expect, it, vi } from 'vitest';
import type { NeedVerb } from '@/contract';
import { reviewAdapter } from '@/components/review/adapter';
import { missingInputs, valueOf, valuesToSend } from '@/components/review/inputs-derive';
import type { ReviewNeedRow } from '@/components/review/types';

const verb = (id: NeedVerb['id'], label: string, primary = false): NeedVerb => ({ id, label, kbd: null, primary, call: { route: 'draftVdpUpdate', params: {}, body: {} }, href: null, undoable: true, feature: null });
const inputs = [
  { field: 'persona', label: 'Persona', required: true, multiline: false, options: ['Developer', 'Admin'], suggested: 'Admin' },
  { field: 'notes', label: 'Notes', required: false, multiline: true, options: [], suggested: null },
  { field: 'account_executives', label: 'AE', required: true, multiline: false, options: [], suggested: null },
];
const row = (over: Partial<ReviewNeedRow> = {}) => ({ id: 'vdp_gap:1', kind: 'vdp_gap', title: 'T', why: '', verbs: [verb('accept', 'Stage it', true), verb('snooze', 'Later'), verb('dismiss', 'Not mine')], inputs, ...over }) as unknown as ReviewNeedRow;

describe('review inputs', () => {
  it('the suggestion prefills; what you typed wins, even cleared', () => {
    expect(valueOf(inputs[0]!, undefined)).toBe('Admin');
    expect(valueOf(inputs[0]!, { persona: 'Developer' })).toBe('Developer');
    expect(valueOf(inputs[0]!, { persona: '' })).toBe('');
  });
  it('a required empty field blocks accept and is named', () => {
    expect(missingInputs(row(), undefined)).toEqual(['AE']);
    expect(missingInputs(row(), { account_executives: '  ' })).toEqual(['AE']);
    expect(missingInputs(row(), { account_executives: 'a@example.com' })).toEqual([]);
    expect(missingInputs(row({ inputs: undefined }), undefined)).toEqual([]);
  });
  it('values carry every non-empty field; none for a row without inputs', () => {
    expect(valuesToSend(row(), { account_executives: ' a@example.com ', notes: '' })).toEqual({ persona: 'Admin', account_executives: 'a@example.com' });
    expect(valuesToSend(row({ inputs: undefined }), undefined)).toBeUndefined();
  });
  it('the adapter blocks accept until required fields are filled, then sends values; other verbs send none', async () => {
    const decide = vi.fn(async () => ({ auditId: 'a1' }));
    const typed: { v?: Record<string, string> } = {};
    const a = reviewAdapter({ decide, undoAudit: vi.fn(), refetch: vi.fn(), typedOf: () => typed.v }, new Map());
    expect(a.can!('approve', row())).toBe(false);
    expect(a.can!('snooze', row())).toBe(true);
    typed.v = { account_executives: 'a@example.com' };
    expect(a.can!('approve', row())).toBe(true);
    await a.approve(row());
    expect(decide).toHaveBeenLastCalledWith(expect.anything(), { verb: 'accept', values: { persona: 'Admin', account_executives: 'a@example.com' } });
    await a.snooze!(row());
    expect(decide).toHaveBeenLastCalledWith(expect.anything(), { verb: 'snooze' });
    await a.approve(row({ inputs: undefined }));
    expect(decide).toHaveBeenLastCalledWith(expect.anything(), { verb: 'accept' });
  });
});
