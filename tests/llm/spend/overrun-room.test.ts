import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { askMoreUsd, exceededOf, overrunRoomUsd } from '@/llm/spend/governor';

// the room is off for the other spend tests (tests/setup/spend-room.ts); here it is the real one
beforeEach(() => {
  vi.stubEnv('CC_SPEND_OVERRUN_FLOOR_USD', '');
  vi.stubEnv('CC_SPEND_OVERRUN_FRACTION', '');
});
afterEach(() => vi.unstubAllEnvs());

const hold = (heldUsd: number, spentUsd: number, scope: 'scan_run' | 'chat_message' = 'scan_run') => ({ scope, heldUsd, spentUsd, state: 'open' as const, answerUsd: null });

describe('a hold has room before it asks', () => {
  it('cents over a cents-sized estimate are not a question', () => {
    expect(exceededOf(hold(0.04, 0.05))).toBe('continue');
    expect(exceededOf(hold(0.04, 0.29))).toBe('continue');
    expect(exceededOf(hold(0.04, 0.3))).toBe('ask');
    expect(exceededOf(hold(0.004, 0.005))).toBe('continue');
  });
  it('a dollar over a $5 hold is', () => {
    expect(overrunRoomUsd({ scope: 'scan_run', heldUsd: 5 })).toBe(1);
    expect(exceededOf(hold(5, 5.99))).toBe('continue');
    expect(exceededOf(hold(5, 6.01))).toBe('ask');
  });
  it('the room is the larger of the floor and a fifth of the hold', () => {
    expect(overrunRoomUsd({ scope: 'scan_run', heldUsd: 0.5 })).toBe(0.25);
    expect(overrunRoomUsd({ scope: 'scan_run', heldUsd: 50 })).toBe(10);
  });
  it("an Assistant message keeps the limit the user set: no room", () => {
    expect(overrunRoomUsd({ scope: 'chat_message', heldUsd: 0.25 })).toBe(0);
    expect(exceededOf(hold(0.25, 0.27, 'chat_message'))).toBe('ask');
  });
  it('a stopped hold still asks, an allowed-for-today one never does', () => {
    expect(exceededOf({ ...hold(0.04, 0.01), state: 'denied' as never })).toBe('ask');
    expect(exceededOf({ ...hold(0.04, 99), state: 'approved' as never })).toBe('continue');
  });
  it('Allow more offers at least the room, so the answer is not asked again at once', () => {
    expect(askMoreUsd({ scope: 'scan_run', heldUsd: 0.04, estimate: { p50: 0.02, p90: 0.04, basis: 'history', n: 12 } })).toBe(0.25);
    expect(askMoreUsd({ scope: 'scan_run', heldUsd: 5, estimate: { p50: 4, p90: 5, basis: 'history', n: 12 } })).toBe(2.5);
  });
});
