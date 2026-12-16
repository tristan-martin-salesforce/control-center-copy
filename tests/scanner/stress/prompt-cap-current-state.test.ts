/**
 * A prompt cap on a scope that reads the current state (the Org62 book) is not split by time: every window holds the
 * same rows, so each half read the whole book again and capped again (a first scan: 36 failed runs, $0.82, for a
 * book of 101 opportunities). It runs once more, same window, with the guard lifted (`scan.longPrompt`), then goes
 * the half-size-pages way. A windowed scope (opps) still splits. Fake runner, placeholders.
 */
import { describe, expect, it } from 'vitest';

import { FakeClock } from '../../../src/scanner/runtime/clock';
import { org62Spec } from '../../../src/scanner/runtime/connectors';
import { scanJob, type ScanJob } from '../../../src/scanner/runtime/jobs';
import { ScannerRuntime } from '../../../src/scanner/runtime/scanner-runtime';
import { InMemoryScannerStore } from '../../../src/scanner/store-memory';
import type { SkillRunner } from '../../../src/scanner/types';
import { PROFILE } from '../runtime/helpers/world';

const NOW = '2026-11-30T21:00:00.000Z';
const W = { from: '2026-10-31T21:00:00.000Z', to: NOW }; // 30 days: a time split would be possible

function world() {
  const seen: Array<Record<string, unknown>> = [];
  const runner: SkillRunner = {
    run: async (input) => {
      seen.push({ ...(input.vars ?? {}) });
      return { ok: false, costUsd: 0, inputTokens: 0, outputTokens: 0, turns: 0, error: { message: 'prompt cap: the next request would be about 102685 tokens, past the 100000-token long-prompt tier', errorClass: 'config' } } as never;
    },
  };
  const clock = new FakeClock(NOW);
  const store = new InMemoryScannerStore({ clock, profile: structuredClone(PROFILE), hardCapUsd: 50, softCapUsd: 2 });
  const runtime = new ScannerRuntime({ store, runner, specs: [org62Spec({ mcpServers: () => ({}) })], clock, reevaluate: async () => {} });
  return { runtime, seen };
}

const job = (scope: string, vars?: Record<string, string>): ScanJob => scanJob({ connector: 'org62', scope, window: W, mode: 'head', trigger: 'catch_up', runAt: NOW, ...(vars ? { vars } : {}) });

describe('prompt cap on a scope that reads the current state', () => {
  it('the book: no time split; one retry of the same window with the guard lifted; then it is not lifted again', async () => {
    const { runtime, seen } = world();
    const first = await runtime.executeJob(job('book'));
    expect(first.status).toBe('failed');
    expect(first.followUps).toHaveLength(1);
    const retry = first.followUps[0] as ScanJob;
    expect(retry.window).toEqual(W); // the same window: nothing was split
    expect(retry.vars?.['scan.longPrompt']).toBe('allow');
    expect(first.detail).toMatch(/once more past the long-prompt tier/);
    expect(first.detail).not.toMatch(/window split/);

    const second = await runtime.executeJob(retry);
    expect(seen.at(-1)!['scan.longPrompt']).toBe('allow'); // the runner was told to lift the guard
    expect(second.followUps.every((f) => (f as ScanJob).vars?.['scan.longPrompt'] !== 'allow' || (f as ScanJob).window.from === W.from)).toBe(true);
    expect(second.followUps.filter((f) => (f as ScanJob).window.from !== W.from)).toHaveLength(0); // never split by time
    expect(second.detail).not.toMatch(/once more past the long-prompt tier/);
  });

  it('a windowed scope (opps) still splits its window in two', async () => {
    const { runtime } = world();
    const r = await runtime.executeJob(job('opps'));
    expect(r.followUps).toHaveLength(2);
    expect(r.detail).toMatch(/window split/);
    expect((r.followUps[0] as ScanJob).vars?.['scan.longPrompt']).toBeUndefined();
  });
});
