/**
 * The Daily Review's derivations: tabs, reviewable rows, a card's content with and without the new fields, minutes
 * left, "like it" rows and where `o` goes.
 */
import { describe, expect, it } from 'vitest';
import type { NeedVerb } from '@/contract';
import { canApprove, cardOf, choicesOf, describeLike, estimateSecOf, isReviewable, likeRows, minutesLeft, minutesLeftText, openTargetOf, reviewableRows, reviewTodayLabel, rowsInTab, scopeOf, tabCounts, toneOf, whenText, whereLine } from '@/components/review/model';
import type { ReviewNeedRow } from '@/components/review/types';

const verb = (over: Partial<NeedVerb> & Pick<NeedVerb, 'id'>): NeedVerb => ({ label: over.id, kbd: null, primary: false, call: { route: 'itemAction', params: {}, body: {} }, href: null, undoable: true, feature: null, ...over });
const row = (id: string, over: Partial<ReviewNeedRow> = {}): ReviewNeedRow =>
  ({
    id: `time_ready_to_log:${id}`,
    kind: 'time_ready_to_log',
    title: `Row ${id}`,
    why: 'It is ready',
    who: null,
    account: null,
    opp: null,
    verbs: [verb({ id: 'accept', label: 'Log it', primary: true })],
    groupKey: 'today',
    urgency: 0.5,
    since: '2026-12-01T09:00:00.000Z',
    source: null,
    estimateMin: null,
    confidence: null,
    subject: null,
    also: [],
    ...over,
  }) as ReviewNeedRow;

describe('tabs', () => {
  it('a row lands in its scope, from the field or from its kind', () => {
    expect(scopeOf(row('a'))).toBe('time');
    expect(scopeOf(row('b', { kind: 'dc_suggestion' }))).toBe('org62');
    expect(scopeOf(row('c', { kind: 'vdp_change' }))).toBe('vdp');
    expect(scopeOf(row('d', { kind: 'spend_ask' }))).toBe('other');
    expect(scopeOf(row('e', { reviewScope: 'vdp' }))).toBe('vdp');
  });

  it('counts per tab; Everything holds the other kinds too', () => {
    const rows = [row('a'), row('b', { kind: 'dc_suggestion' }), row('c', { kind: 'vdp_change' }), row('d', { kind: 'spend_ask' })];
    expect(tabCounts(rows)).toEqual({ all: 4, time: 1, org62: 1, vdp: 1 });
    expect(rowsInTab(rows, 'org62').map((r) => r.title)).toEqual(['Row b']);
    expect(rowsInTab(rows, 'all')).toHaveLength(4);
  });
});

describe('reviewable rows', () => {
  it('walks a row it can approve or one that has choices to pick; not a page of its own', () => {
    const page = row('p', { verbs: [verb({ id: 'review', primary: true, call: null, href: '/outbox' })] });
    const pick = row('k', { verbs: [verb({ id: 'review', primary: true, call: null, href: '/x' })], choices: [{ id: 'c1', label: 'Acme', verb: 'answer' }] });
    const answer = row('q', { verbs: [verb({ id: 'answer', primary: true, choices: [{ id: 'o1', label: 'Opp one' }] })] });
    const engine = row('e', { verbs: [verb({ id: 'edit', primary: true, call: null, href: '/activity' })], reviewScope: 'time' });
    expect([isReviewable(row('a')), isReviewable(page), isReviewable(pick), isReviewable(answer), isReviewable(engine)]).toEqual([true, false, true, true, true]);
    expect(reviewableRows([row('a'), page, pick]).map((r) => r.id)).toEqual(['time_ready_to_log:a', 'time_ready_to_log:k']);
    expect(canApprove(answer)).toBe(false);
  });

  it('offers at most three choices, from the row or from its answer verb', () => {
    const four = ['1', '2', '3', '4'].map((id) => ({ id, label: id, verb: 'answer' as const }));
    expect(choicesOf(row('a', { choices: four }))).toHaveLength(3);
    const answer = row('q', { verbs: [verb({ id: 'answer', choices: [{ id: 'o1', label: 'Opp one' }] })] });
    expect(choicesOf(answer)).toEqual([{ id: 'o1', label: 'Opp one', verb: 'answer' }]);
    expect(choicesOf(row('a'))).toEqual([]);
  });
});

describe('the card', () => {
  it('uses the new fields when the row has them', () => {
    const c = cardOf(
      row('a', {
        question: 'Which opp is this meeting for?',
        evidence: [{ label: 'Attendees', detail: 'Dana, Sam', kind: 'meeting' }],
        suggestion: { label: 'Data 360 Rollout', why: 'the title names it', confidence: 'likely' },
        choices: [{ id: 'c1', label: 'Rollout', verb: 'answer' }],
      }),
    );
    expect(c.question).toBe('Which opp is this meeting for?');
    expect(c.evidence).toEqual([{ label: 'Attendees', detail: 'Dana, Sam', kind: 'meeting' }]);
    expect(c.suggestion?.label).toBe('Data 360 Rollout');
    expect(c.choices).toHaveLength(1);
  });

  it('degrades without them: title, why, source link and estimate', () => {
    const c = cardOf(row('a', { source: { label: 'Slack thread', url: 'https://example.com/t' }, estimateMin: 15 }));
    expect(c.question).toBe('Row a');
    expect(c.suggestion).toBeNull();
    expect(c.choices).toEqual([]);
    expect(c.evidence).toEqual([
      { label: 'Why', detail: 'It is ready', kind: 'note' },
      { label: 'Source', detail: 'Slack thread', url: 'https://example.com/t', kind: 'other' },
      { label: 'Duration', detail: '~15 min', kind: 'other' },
    ]);
    expect(c.kindLabel).toBe('Time');
  });

  it('colour is state: unsure is at risk, a DC is ready, the rest are to act on', () => {
    expect(toneOf({ kind: 'time_ready_to_log', suggestion: { label: 'x', why: 'y', confidence: 'unsure' } })).toBe('warn');
    expect(toneOf({ kind: 'dc_suggestion' })).toBe('ok');
    expect(toneOf({ kind: 'vdp_change' })).toBe('brand');
  });

  it('shows the opp without its account prefix', () => {
    const ref = (label: string) => ({ id: 'x', label, href: null });
    expect(whereLine({ account: ref('Acme Health'), opp: ref('Acme Health – Data 360 Rollout') })).toBe('Acme Health · Data 360 Rollout');
    expect(whereLine({ account: null, opp: null })).toBeNull();
  });

  it('writes a date, and leaves other text alone', () => {
    expect(whenText('2026-12-01T09:00:00.000Z')).toBe('Tue, Dec 1');
    expect(whenText('last Tuesday')).toBe('last Tuesday');
    expect(whenText(null)).toBeNull();
  });
});

describe('time left', () => {
  it('sums the rows: estimateSec, else estimateMin, else 30 s; at least a minute while any are left', () => {
    expect(estimateSecOf(row('a', { estimateSec: 45 }))).toBe(45);
    expect(estimateSecOf(row('a', { estimateMin: 2 }))).toBe(120);
    expect(estimateSecOf(row('a'))).toBe(30);
    expect(minutesLeft([])).toBe(0);
    expect(minutesLeft([row('a')])).toBe(1);
    expect(minutesLeft(Array.from({ length: 14 }, (_, i) => row(String(i))))).toBe(7);
    expect(minutesLeftText([row('a')])).toBe('~1 min left');
    expect(minutesLeftText([])).toBeNull();
    expect(reviewTodayLabel(Array.from({ length: 23 }, (_, i) => row(String(i), { estimateSec: 18 })))).toBe('Review today · 23 · ~7 min');
  });
});

describe('apply to the ones like it', () => {
  const rows = [row('a', { batchKey: 'acct:1' }), row('b', { batchKey: 'acct:1', title: 'Weekly sync' }), row('c', { batchKey: 'acct:2' }), row('d'), row('e', { batchKey: 'acct:1', verbs: [verb({ id: 'answer', primary: true })] })];

  it('are the pending rows with the same batchKey that `a` can take, this one included', () => {
    expect(likeRows(rows[0]!, rows).map((r) => r.id)).toEqual(['time_ready_to_log:a', 'time_ready_to_log:b']);
    expect(likeRows(rows[2]!, rows).map((r) => r.id)).toEqual(['time_ready_to_log:c']);
    expect(likeRows(rows[3]!, rows)).toHaveLength(1);
    expect(likeRows(rows[4]!, rows)).toHaveLength(1);
  });

  it('lists a row with its estimate', () => {
    expect(describeLike(row('a', { title: 'Acme sync', estimateMin: 30 }))).toBe('Acme sync · ~30 min');
    expect(describeLike(row('a', { title: 'Acme sync' }))).toBe('Acme sync');
  });
});

describe('open', () => {
  it('goes to the panel, else the page, else the source', () => {
    expect(openTargetOf(row('a', { kind: 'outbox_draft', id: 'outbox_draft:d1' }))).toEqual({ to: 'panel', entity: { kind: 'draft', id: 'd1', label: 'Row a' } });
    expect(openTargetOf(row('b', { verbs: [verb({ id: 'open', call: null, href: '/deals' })] }))).toEqual({ to: 'href', href: '/deals' });
    expect(openTargetOf(row('c', { source: { label: 's', url: 'https://example.com' } }))).toEqual({ to: 'url', url: 'https://example.com' });
    expect(openTargetOf(row('d'))).toBeNull();
    expect(openTargetOf(row('e', { subject: 'activity:e1' }))).toEqual({ to: 'panel', entity: { kind: 'activity_entry', id: 'e1', label: 'Row e' } });
  });
});
