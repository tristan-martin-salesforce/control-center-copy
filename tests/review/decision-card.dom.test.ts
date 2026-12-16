// @vitest-environment jsdom
/**
 * The decision card in the DOM: the new fields draw the question, the evidence (links as links, a duration read-only),
 * "The app suggests X because Y · Likely" and numbered choices that pick; a row without them still draws its title, why
 * and source.
 */
import { createElement as h } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@/components/composer/__tests__/dom';
import { DecisionCard } from '@/components/review/DecisionCard';
import type { ReviewNeedRow } from '@/components/review/types';

const { act } = await import('react');

const base = {
  id: 'time_ready_to_log:t1',
  kind: 'time_ready_to_log',
  title: 'Acme weekly sync',
  why: 'Ready to log',
  who: null,
  account: { id: 'a1', label: 'Acme Health', href: null },
  opp: { id: 'o1', label: 'Acme Health – Data 360 Rollout', href: null },
  verbs: [{ id: 'accept', label: 'Log it', kbd: null, primary: true, call: { route: 'itemAction', params: {}, body: {} }, href: null, undoable: true, feature: null }],
  groupKey: 'today',
  urgency: 0.5,
  since: '2026-12-01T09:00:00.000Z',
  source: null,
  estimateMin: null,
  confidence: null,
  subject: null,
  also: [],
} as unknown as ReviewNeedRow;

afterEach(async () => cleanup());

describe('DecisionCard', () => {
  it('draws the question, evidence, suggestion and numbered choices; a choice picks', async () => {
    const pick = vi.fn();
    const row: ReviewNeedRow = {
      ...base,
      question: 'Which opp was this meeting for?',
      evidence: [
        { label: 'Calendar', detail: 'Acme weekly sync', url: 'https://example.com/cal', kind: 'calendar' },
        { label: 'Said', detail: 'Let us pick up the rollout', kind: 'slack' },
        { label: 'Duration', detail: '1 h', kind: 'calendar' },
      ],
      suggestion: { label: 'Data 360 Rollout', why: 'the title names it', confidence: 'likely' },
      choices: [
        { id: 'c1', label: 'Data 360 Rollout', verb: 'answer' },
        { id: 'c2', label: 'Agentforce Pilot', detail: 'Acme Health', verb: 'answer' },
      ],
    };
    const r = await render(h(DecisionCard, { row, ctx: { position: 1, total: 3, pick } }));
    const text = r.container.textContent!;
    expect(r.container.querySelector('h3')!.textContent).toBe('Which opp was this meeting for?');
    expect(text).toContain('Acme Health · Data 360 Rollout');
    expect(text).toContain('The app suggests Data 360 Rollout because the title names it');
    expect(text).toContain('Likely');
    const link = r.container.querySelector<HTMLAnchorElement>('[data-testid="review-evidence"] a')!;
    expect(link.getAttribute('href')).toBe('https://example.com/cal');
    expect(link.getAttribute('rel')).toContain('noopener');
    expect(r.container.querySelector('blockquote')!.textContent).toBe('Let us pick up the rollout');
    expect(r.container.querySelector('[data-readonly]')!.textContent).toBe('1 h');
    const buttons = [...r.container.querySelectorAll<HTMLButtonElement>('[data-testid="review-choices"] button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['1Data 360 Rollout', '2Agentforce PilotAcme Health']);
    await act(async () => buttons[1]!.click());
    expect(pick).toHaveBeenCalledWith('c2');
  });

  it('a row without the new fields still draws its title, why and source', async () => {
    const row: ReviewNeedRow = { ...base, source: { label: 'Slack thread', url: 'https://example.com/t' } };
    const r = await render(h(DecisionCard, { row, ctx: { position: 1, total: 1, pick: vi.fn() } }));
    const text = r.container.textContent!;
    expect(r.container.querySelector('h3')!.textContent).toBe('Acme weekly sync');
    expect(text).toContain('Ready to log');
    expect(r.container.querySelector('[data-testid="review-evidence"] a')!.getAttribute('href')).toBe('https://example.com/t');
    expect(r.container.querySelector('[data-testid="review-suggestion"]')).toBeNull();
    expect(r.container.querySelector('[data-testid="review-choices"]')).toBeNull();
  });

  it('input fields: a select for options, a textarea for multiline, the suggestion prefilled; typing reports the field', async () => {
    const onType = vi.fn();
    const row: ReviewNeedRow = {
      ...base,
      inputs: [
        { field: 'persona', label: 'Persona', required: true, multiline: false, options: ['Developer', 'Admin'], suggested: 'Admin' },
        { field: 'notes', label: 'Notes', required: false, multiline: true, options: [], suggested: null },
        { field: 'account_executives', label: 'AE', required: true, multiline: false, options: [], suggested: 'a@example.com' },
      ],
    };
    const r = await render(h(DecisionCard, { row, ctx: { position: 1, total: 1, pick: vi.fn() }, typed: { notes: 'hi' }, onType }));
    const sel = r.container.querySelector<HTMLSelectElement>('select[data-field="persona"]')!;
    expect(sel.value).toBe('Admin');
    expect(r.container.querySelector<HTMLTextAreaElement>('textarea[data-field="notes"]')!.value).toBe('hi');
    const line = r.container.querySelector<HTMLInputElement>('input[data-field="account_executives"]')!;
    expect(line.value).toBe('a@example.com');
    expect(line.required).toBe(true);
    await act(async () => {
      sel.value = 'Developer';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onType).toHaveBeenCalledWith('persona', 'Developer');
  });
});
