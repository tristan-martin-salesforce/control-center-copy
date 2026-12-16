// @vitest-environment jsdom
/** The "This also fixes N rows" offer in the DOM, the adapter's onAnswered hook, and the new-kind chip on the card. */
import { createElement as h } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@/components/composer/__tests__/dom';
import { reviewAdapter } from '@/components/review/adapter';
import { CorrectionBar } from '@/components/review/CorrectionBar';
import { DecisionCard } from '@/components/review/DecisionCard';
import type { ReviewNeedRow } from '@/components/review/types';

const { act } = await import('react');
afterEach(async () => cleanup());

const offer = { entryId: 't1', oppId: 'o1', alsoFixes: [{ id: 'x1', title: 'Acme sync', date: '2026-11-24', hours: 1, why: 'same recurring series' as const }, { id: 'x2', title: 'Acme sync', date: '2026-12-01', hours: 1, why: 'same recurring series' as const }] };
const verb = { id: 'accept', label: 'Log it', kbd: null, primary: true, call: { route: 'patchActivity', params: { id: 't1' }, body: { patch: { oppId: 'o1' } } }, href: null, undoable: true, feature: null };
const base = { id: 'time_ready_to_log:t1', kind: 'time_ready_to_log', title: 'Acme sync', why: '', who: null, account: null, opp: null, verbs: [verb], groupKey: 'today', urgency: 0.5, since: '2026-12-01T09:00:00.000Z', source: null, estimateMin: null, confidence: null, subject: 'activity:t1', also: [] } as unknown as ReviewNeedRow;

describe('CorrectionBar', () => {
  it('lists the rows with their why and applies them with one button', async () => {
    const onApply = vi.fn();
    const onDismiss = vi.fn();
    const r = await render(h(CorrectionBar, { offer, busy: false, error: null, onApply, onDismiss }));
    expect(r.container.querySelector('h3')!.textContent).toBe('This also fixes 2 rows');
    expect(r.container.textContent).toContain('same recurring series');
    expect(r.container.querySelectorAll('[data-testid="review-also-rows"] li')).toHaveLength(2);
    await act(async () => r.container.querySelector<HTMLButtonElement>('[data-testid="review-also-apply"]')!.click());
    expect(onApply).toHaveBeenCalledTimes(1);
    await act(async () => r.container.querySelector<HTMLButtonElement>('[data-testid="review-also-dismiss"]')!.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('shows an error and disables apply while busy', async () => {
    const r = await render(h(CorrectionBar, { offer, busy: true, error: 'Nothing was changed.', onApply: vi.fn(), onDismiss: vi.fn() }));
    expect(r.container.querySelector('[data-testid="review-also-error"]')!.textContent).toBe('Nothing was changed.');
    expect(r.container.querySelector<HTMLButtonElement>('[data-testid="review-also-apply"]')!.disabled).toBe(true);
  });
});

describe('adapter onAnswered', () => {
  it('fires after an accept and after a pick, with the choice id, not after a snooze', async () => {
    const onAnswered = vi.fn();
    const decide = vi.fn(async () => ({ auditId: 'a1' }));
    const a = reviewAdapter({ decide, undoAudit: vi.fn(), refetch: vi.fn(), onAnswered }, new Map());
    const r = { ...base, verbs: [verb, { ...verb, id: 'snooze', primary: false }], choices: [{ id: 'c1', label: 'Other', verb: 'accept' }] } as unknown as ReviewNeedRow;
    await a.approve(r);
    expect(onAnswered).toHaveBeenLastCalledWith(r);
    await a.pick!(r, 'c1');
    expect(onAnswered).toHaveBeenLastCalledWith(r, 'c1');
    onAnswered.mockClear();
    await a.snooze!(r);
    expect(onAnswered).not.toHaveBeenCalled();
  });
});

describe('DecisionCard, new Org62 kinds', () => {
  it('draws an event correction from the generic fields with only a chip label', async () => {
    const row = { ...base, kind: 'event_correction', subject: null, question: 'The Event date looks off. Move it?', evidence: [{ label: 'Org62', detail: 'Dated Nov 30', kind: 'org62' }], suggestion: { label: 'Move to Dec 1', why: 'the calendar says so', confidence: 'sure' }, choices: [{ id: 'c1', label: 'Keep it', verb: 'dismiss' }] } as unknown as ReviewNeedRow;
    const r = await render(h(DecisionCard, { row, ctx: { position: 1, total: 1, pick: vi.fn() } }));
    const text = r.container.textContent!;
    expect(text).toContain('Event fix');
    expect(text).toContain('The Event date looks off. Move it?');
    expect(text).toContain('Dated Nov 30');
    expect(text).toContain('The app suggests Move to Dec 1 because the calendar says so');
    expect(r.container.querySelectorAll('[data-testid="review-choices"] button')).toHaveLength(1);
  });
});
