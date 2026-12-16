/**
 * The review's verbs through the Needs decide route: `a` runs the primary verb, a pick sends its choice's verb with
 * the choiceId, "like it" runs each row's own verb, and Undo reverts exactly the open batch's audit ids.
 */
import { describe, expect, it, vi } from 'vitest';
import type { NeedVerb } from '@/contract';
import { reviewAdapter } from '@/components/review/adapter';
import type { ReviewNeedRow } from '@/components/review/types';

const verb = (id: NeedVerb['id'], label: string, primary = false): NeedVerb => ({ id, label, kbd: null, primary, call: { route: 'itemAction', params: {}, body: {} }, href: null, undoable: true, feature: null });
const row = (id: string, over: Partial<ReviewNeedRow> = {}): ReviewNeedRow =>
  ({
    id: `time_ready_to_log:${id}`,
    kind: 'time_ready_to_log',
    title: `Row ${id}`,
    why: '',
    who: null,
    account: null,
    opp: null,
    verbs: [verb('accept', 'Log it', true), verb('snooze', 'Later'), verb('dismiss', 'Not mine')],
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

function setup() {
  const decide = vi.fn(async (r: ReviewNeedRow, _body: { verb: string; choiceId?: string }) => ({ auditId: `a_${r.id}` }));
  const undoAudit = vi.fn(async (_id: string) => ({}));
  const refetch = vi.fn();
  const open = vi.fn();
  const audits = new Map<string, string>();
  return { a: reviewAdapter({ decide, undoAudit, refetch, open, edit: open }, audits), decide, undoAudit, refetch, open, audits };
}

describe('review adapter', () => {
  it('a, s and x run the row verbs through decide and remember the audit id', async () => {
    const { a, decide, audits, refetch } = setup();
    const r = row('1');
    await a.approve(r);
    await a.snooze!(r);
    await a.dismiss!(r);
    expect(decide.mock.calls.map((c) => c[1])).toEqual([{ verb: 'accept' }, { verb: 'snooze' }, { verb: 'dismiss' }]);
    expect(audits.get(r.id)).toBe(`a_${r.id}`);
    expect(refetch).toHaveBeenCalledTimes(3);
  });

  it('knows what each row can do, and says it in the row words', () => {
    const { a } = setup();
    const pickOnly = row('2', { verbs: [{ ...verb('answer', 'Pick'), primary: true }], choices: [{ id: 'c1', label: 'Acme', verb: 'answer' }] });
    expect(a.can!('approve', pickOnly)).toBe(false);
    expect(a.can!('approve', row('1'))).toBe(true);
    expect(a.labelFor!('approve', row('1'))).toBe('Log it');
    expect(a.labelFor!('dismiss', row('1'))).toBe('Not mine');
  });

  it('a pick sends the choice verb and its id; an unknown choice fails loudly', async () => {
    const { a, decide } = setup();
    const r = row('3', { verbs: [{ ...verb('answer', 'Pick'), primary: true }], choices: [{ id: 'c1', label: 'Acme', verb: 'answer' }] });
    await a.pick!(r, 'c1');
    expect(decide).toHaveBeenCalledWith(r, { verb: 'answer', choiceId: 'c1' });
    await expect(a.pick!(r, 'nope')).rejects.toThrow(/no longer offered/);
  });

  it('like it runs each row once, and Undo reverts all of them in one go', async () => {
    const { a, decide, undoAudit, audits } = setup();
    const rows = [row('1'), row('2'), row('3')];
    await a.batchLike!(rows);
    expect(decide).toHaveBeenCalledTimes(3);
    await a.undo({ verb: 'approve', items: rows });
    expect(undoAudit.mock.calls.map((c) => c[0]).sort()).toEqual(rows.map((r) => `a_${r.id}`).sort());
    expect(audits.size).toBe(0);
  });

  it('a like-it where one row fails says how many did not go through', async () => {
    const decide = vi.fn(async (r: ReviewNeedRow, _body: unknown) => (r.id.endsWith(':2') ? Promise.reject(new Error('boom')) : { auditId: 'a' }));
    const a = reviewAdapter({ decide, undoAudit: vi.fn(), refetch: vi.fn() }, new Map());
    await expect(a.batchLike!([row('1'), row('2')])).rejects.toThrow('1 of 2 did not go through');
  });

  it('e and o are offered only for a row that has somewhere to open', () => {
    const { a } = setup();
    expect(a.openable!(row('1'))).toBe(false);
    expect(a.openable!(row('2', { source: { label: 'Slack', url: 'https://example.com/t' } }))).toBe(true);
  });

  it('o and e open the row', () => {
    const { a, open } = setup();
    const r = row('1');
    a.open!(r);
    a.edit!(r);
    expect(open).toHaveBeenCalledTimes(2);
  });
});
