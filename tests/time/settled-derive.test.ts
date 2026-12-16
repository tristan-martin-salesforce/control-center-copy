/** The calm lines at the top of To log: what shows, what an approve acts on, and the overdue tag on a group. */
import { describe, expect, it } from 'vitest';
import type { ActivityEntry } from '@/contract';
import { groupLabelOf } from '@/components/time/fix-label';
import { approvedTitle, dayLine, internalLine, looksRightLine, settledView, waitingRows } from '@/components/time/settled-derive';
import type { SettledRows } from '@/components/time/settled-types';

const e = (id: string, status: string, durationH = 1): ActivityEntry => ({ id, status, durationH, date: '2026-12-01', description: id }) as unknown as ActivityEntry;
const rows = [e('a', 'proposed', 1), e('b', 'needs_input', 0.5), e('c', 'approved', 2), e('d', 'proposed', 1.5)];
const byId = new Map(rows.map((r) => [r.id, r] as const));
const settled: SettledRows = {
  looksRight: { ids: ['a', 'b', 'c', 'zzz'], count: 4, hours: 3.5, why: 'Each has an opp the app is sure of' },
  internal: { ids: ['d'], count: 1, hours: 1.5, byDay: [{ day: '2026-12-01', count: 1, hours: 1.5 }] },
};

describe('settled lines', () => {
  it('words', () => {
    expect(looksRightLine(42)).toBe('42 rows look right');
    expect(looksRightLine(1)).toBe('1 row looks right');
    expect(internalLine(2.5)).toBe('2.5 h internal work');
    expect(dayLine({ day: '2026-12-01', count: 3, hours: 1.5 })).toBe('Tue, Dec 1 · 3 rows · 1.5 h');
    expect(approvedTitle('internal', 1)).toBe('Approved internal work: 1 row');
  });

  it('an approve acts only on rows still waiting', () => {
    expect(waitingRows(settled.looksRight.ids, byId).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('shows what is waiting; nothing when nothing is; the route count before the log loads', () => {
    const v = settledView(settled, byId);
    expect(v.looksRight?.n).toBe(2);
    expect(v.looksRight?.why).toContain('sure');
    expect(v.internal).toMatchObject({ n: 1, hours: 1.5 });
    expect(settledView(null, byId)).toEqual({ looksRight: null, internal: null });
    expect(settledView({ ...settled, looksRight: { ...settled.looksRight, ids: ['c'] } }, byId).looksRight).toBeNull();
    expect(settledView(settled, new Map()).looksRight?.n).toBe(4);
  });
});

describe('group label', () => {
  const g = { label: 'Tue 20 Oct', kind: 'day' as const, due: '2026-10-31' };
  it('tags a group of an ended quarter overdue, never Internal, never without a today', () => {
    expect(groupLabelOf(g, '2026-12-02')).toBe('Tue 20 Oct · overdue');
    expect(groupLabelOf(g, '2026-10-20')).toBe('Tue 20 Oct');
    expect(groupLabelOf({ ...g, kind: 'internal' }, '2026-12-02')).toBe('Tue 20 Oct');
    expect(groupLabelOf(g)).toBe('Tue 20 Oct');
  });
});
