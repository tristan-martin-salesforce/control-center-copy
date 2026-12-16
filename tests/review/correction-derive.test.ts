/**
 * "This also fixes N rows": which opp an accept or a pick sets, and the offer's words. Also the one review count, the
 * URL tab, the chips for the new Org62 kinds, and the settled lines' derivations live in the sibling files.
 */
import { describe, expect, it } from 'vitest';
import type { NeedVerb } from '@/contract';
import { activityIdOf, alsoLine, alsoRowText, applyLabel, findOppId, oppIdOfDecision, sharedWhy } from '@/components/review/correction-derive';
import { cardOf, hrefForTab, kindLabelOf, reviewCount, reviewTodayLabel, tabFromQuery } from '@/components/review/model';
import type { ReviewNeedRow } from '@/components/review/types';

const verb = (body: Record<string, unknown>): NeedVerb => ({ id: 'accept', label: 'Accept', kbd: null, primary: true, call: { route: 'patchActivity', params: { id: 't1' }, body }, href: null, undoable: true, feature: null });
const row = (over: Partial<ReviewNeedRow> = {}): ReviewNeedRow =>
  ({ id: 'time_ready_to_log:t1', kind: 'time_ready_to_log', title: 'Acme sync', why: '', who: null, account: null, opp: null, verbs: [verb({ patch: { oppId: 'o-sug' } })], groupKey: 'today', urgency: 0.5, since: '2026-12-01T09:00:00.000Z', source: null, estimateMin: null, confidence: null, subject: 'activity:t1', also: [], ...over }) as ReviewNeedRow;

describe('correction derive', () => {
  it('reads the activity id from the subject, only for a time question', () => {
    expect(activityIdOf({ subject: 'activity:t1' })).toBe('t1');
    expect(activityIdOf({ subject: 'draft:d1' })).toBeNull();
    expect(activityIdOf({ subject: null })).toBeNull();
  });

  it('finds an oppId nested in a payload', () => {
    expect(findOppId({ body: { patch: { oppId: 'o1' } } })).toBe('o1');
    expect(findOppId({ patch: { durationH: 1 } })).toBeNull();
    expect(findOppId(null)).toBeNull();
  });

  it('an accept sets the primary verb body opp; a pick sets its choice input opp', () => {
    const r = row({ choices: [{ id: 'c1', label: 'Other', verb: 'accept', input: { body: { patch: { oppId: 'o-alt' } } } }, { id: 'c2', label: 'Internal', verb: 'accept', input: { body: { patch: { internal: true } } } }] });
    expect(oppIdOfDecision(r)).toBe('o-sug');
    expect(oppIdOfDecision(r, 'c1')).toBe('o-alt');
    expect(oppIdOfDecision(r, 'c2')).toBeNull();
    expect(oppIdOfDecision(row({ subject: 'draft:d1' }))).toBeNull();
  });

  it('words the offer', () => {
    expect(alsoLine(1)).toBe('This also fixes 1 row');
    expect(alsoLine(3)).toBe('This also fixes 3 rows');
    expect(applyLabel(1)).toBe('Fix it');
    expect(applyLabel(4)).toBe('Fix all 4');
    expect(alsoRowText({ id: 'x', title: 'Acme sync', date: '2026-12-01', hours: 1.5, why: 'same recurring series' as const })).toBe('2026-12-01 · Acme sync · 1.5 h');
    const a = { id: 'a', title: 'A', date: 'd', hours: 1, why: 'same recurring series' as const };
    expect(sharedWhy([a, { ...a, id: 'b' }])).toBe('same recurring series');
    expect(sharedWhy([a, { ...a, id: 'b', why: 'same account' as const }])).toBeNull();
    expect(sharedWhy([])).toBeNull();
  });
});

describe('review model additions', () => {
  it('one count for every surface', () => {
    const rows = [row(), row({ id: 'time_ready_to_log:t2' })];
    expect(reviewCount(rows)).toBe(2);
    expect(reviewCount(undefined)).toBe(0);
    expect(reviewTodayLabel(rows)).toContain('Review today · 2 ·');
  });

  it('the tab round-trips through the URL', () => {
    expect(tabFromQuery('org62')).toBe('org62');
    expect(tabFromQuery('nonsense')).toBe('all');
    expect(tabFromQuery(null)).toBe('all');
    expect(hrefForTab('org62')).toBe('/review?tab=org62');
    expect(hrefForTab('all')).toBe('/review');
    expect(tabFromQuery(new URL(`http://x${hrefForTab('vdp')}`).searchParams.get('tab'))).toBe('vdp');
  });

  it('new Org62 kinds get a chip and render from the generic fields', () => {
    expect(kindLabelOf('event_correction')).toBe('Event fix');
    expect(kindLabelOf('not_found_relog')).toBe('Re-log');
    expect(kindLabelOf('missed')).toBe('Missed');
    expect(kindLabelOf('time_ready_to_log')).toBe('Time');
    expect(kindLabelOf('time_ready_to_log', 'event_correction')).toBe('Event correction');
    expect(kindLabelOf('time_ready_to_log', 'not_in_org62')).toBe('Not in Org62');
    expect(kindLabelOf('dc_suggestion', 'missed_opp')).toBe('Missed opp');
    expect(cardOf(row({ reviewKind: 'missed_opp' })).kindLabel).toBe('Missed opp');
    expect(kindLabelOf('some_new_kind')).toBe('Some new kind');
    const c = cardOf(row({ kind: 'event_correction' as never, question: 'Fix the Event date?', evidence: [{ label: 'Org62', detail: 'Date is 2026-11-30', kind: 'org62' }], suggestion: { label: 'Move to Dec 1', why: 'the calendar says so', confidence: 'sure' }, choices: [{ id: 'c1', label: 'Keep', verb: 'dismiss' }] }));
    expect(c.kindLabel).toBe('Event fix');
    expect(c.question).toBe('Fix the Event date?');
    expect(c.evidence).toHaveLength(1);
    expect(c.suggestion?.label).toBe('Move to Dec 1');
    expect(c.choices).toHaveLength(1);
  });
});
