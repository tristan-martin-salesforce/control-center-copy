/**
 * Done / Move / Not now take the item off Home at once. The patch must touch GET /home only: ['home'] is also the
 * topic of listNeeds, whose payload has no doNow, and stripItem threw "reading 'cards'" on it (the Done button failed).
 */
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import type { HomePayload } from '@/contract';
import { queryKey } from '@/client/api';

import { stripItem } from './model';
import { dropFromHome } from './useHomeActions';

const home = {
  doNow: { cards: [{ kind: 'item', id: 'w1', rank: 1 }, { kind: 'item', id: 'w2', rank: 2 }], total: 2 },
  looksDone: { count: 0, rows: [] },
  sections: [],
} as unknown as HomePayload;
const needs = { rows: [{ id: 'n1' }], total: 1 };

describe('dropFromHome', () => {
  it('strips the item from GET /home and leaves other queries of the home topic alone', () => {
    const client = new QueryClient();
    client.setQueryData(queryKey('getHome', { wide: '0' } as never), home);
    client.setQueryData(queryKey('listNeeds'), needs);
    expect(() => dropFromHome({ client } as never, 'w1')).not.toThrow();
    const after = client.getQueryData<HomePayload>(queryKey('getHome', { wide: '0' } as never))!;
    expect(after.doNow.cards.map((c) => c.id)).toEqual(['w2']);
    expect(after.doNow.cards[0]!.rank).toBe(1);
    expect(client.getQueryData(queryKey('listNeeds'))).toBe(needs);
  });

  it("is why the prefix matters: stripItem on a Needs payload throws the reported 'cards' TypeError", () => {
    expect(() => stripItem(needs as never, 'w1')).toThrow(/cards/);
  });
});
