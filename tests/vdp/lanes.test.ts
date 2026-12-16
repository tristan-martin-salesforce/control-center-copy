/**
 * VDP as lanes (Daily Review phase 3), against the real mock DataSource: the calm tree (folded companies, at most four
 * open, ?focus= force-opens, eight lines then "Show N more", section labels only above more than one item), the
 * Sending lane (derived from the existing runs when the server sends no `pushHistory`).
 */
import { describe, expect, it } from 'vitest';

import type { VdpPushHistory, VdpPushRun } from '../../src/contract';
import { foldRecent, historyFromRuns, ITEMS_SHOWN, MAX_OPEN_COMPANIES, openCompanies, sendingModel, showSectionLabel, visibleItems, type ChangeCompany } from '../../src/components/time/vdp-lanes-derive';
import { LAST_AE_REASON } from '../../src/components/time/vdp-people';
import { kindLabelOf } from '../../src/components/review/model';

const fake = (id: string, needsYou: number, toPush: number, keys = [id]): ChangeCompany => ({ id, name: id, head: { detailsKey: id } as never, vdps: [], toPush, needsYou, keys });

describe('fold and open', () => {
  const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((n, i) => fake(n, 6 - i, 1));
  it('at most four companies open by default, the first four (needs-you first)', () => {
    expect([...openCompanies(six)]).toEqual(['a', 'b', 'c', 'd'].slice(0, MAX_OPEN_COMPANIES));
  });
  it('?focus= force-opens its company even past the cap; the user can still fold others', () => {
    const open = openCompanies([...six, fake('z', 0, 1, ['z', 'vdp-z'])], {}, 'vdp-z');
    expect(open.has('z')).toBe(true);
    expect(open.size).toBe(5);
    expect(openCompanies(six, { a: false }).has('a')).toBe(false);
    expect(openCompanies(six, { f: true }).has('f')).toBe(true);
  });
  it('companies with nothing to do stay folded', () => {
    expect(openCompanies([fake('quiet', 0, 0)]).size).toBe(0);
  });
  it('eight lines, then "Show N more"; Show all opens the rest', () => {
    const items = Array.from({ length: 11 }, (_, i) => i);
    expect(visibleItems(items, false)).toEqual({ shown: items.slice(0, ITEMS_SHOWN), hidden: 3 });
    expect(visibleItems(items, true).hidden).toBe(0);
    expect(visibleItems(items.slice(0, 8), false).hidden).toBe(0);
  });
  it('a section label shows only above a section with more than one item, once', () => {
    const v = { sectionCounts: { people: 1, assets: 3 } };
    expect(showSectionLabel(v, 'people', undefined)).toBe(false);
    expect(showSectionLabel(v, 'assets', undefined)).toBe(true);
    expect(showSectionLabel(v, 'assets', 'assets')).toBe(false);
  });
  it('autopilot’s applied list folds to the newest five', () => {
    expect(foldRecent([1, 2, 3, 4, 5, 6, 7], false)).toEqual({ shown: [1, 2, 3, 4, 5], hidden: 2 });
  });
});

describe('the Sending lane', () => {
  const run = (id: string, state: VdpPushRun['state'], nodes: Array<[string, string]>, at = '2026-11-30T10:00:00.000Z'): VdpPushRun =>
    ({ id, at, dryRun: false, state, finishedAt: null, nodes: nodes.map(([key, s]) => ({ key, state: s, title: key, op: 'add_asset', companyName: 'Acme', detail: s === 'failed' ? 'VDP refused it' : null, at, draftId: null })) }) as never;

  it('without pushHistory it derives from the existing runs: failed and running first, finished folded', () => {
    const m = sendingModel({ pushes: [run('r1', 'running', [['a', 'applied'], ['b', 'running']]), run('r2', 'done', [['c', 'applied'], ['d', 'failed']]), run('r3', 'done', [['e', 'applied']])] });
    expect(m.lines.map((l) => [l.id, l.state])).toEqual([['r1', 'running'], ['r2', 'needs_fix']]);
    expect(m.lines[1]).toMatchObject({ progress: 'done 1 of 2', failed: 1, next: 'VDP refused it' });
    expect(m.finished.map((l) => l.id)).toEqual(['r3']);
    expect(m.failed).toBe(1);
  });
  it('a stopped push needs a fix', () => {
    expect(historyFromRuns([run('r9', 'stopped', [['a', 'applied'], ['b', 'queued']])]).runs[0]!.state).toBe('needs_fix');
  });
  it('with pushHistory it uses the server’s runs and its finishedThisWeek', () => {
    const pushHistory: VdpPushHistory = { finishedThisWeek: 4, runs: [{ id: 'h1', at: '2026-11-30T10:00:00.000Z', title: 'Push · 31 items', counts: { total: 31, done: 23, failed: 0, skipped: 0, waiting: 8 }, state: 'running', dryRun: false, failures: [] }, { id: 'h2', at: '2026-11-29T10:00:00.000Z', title: 'Push · 5 items', counts: { total: 5, done: 5, failed: 0, skipped: 0, waiting: 0 }, state: 'done', dryRun: false, failures: [] }] };
    const m = sendingModel({ pushes: [], pushHistory } as never);
    expect(m.lines[0]).toMatchObject({ title: 'Push · 31 items', progress: 'done 23 of 31' });
    expect(m.finishedThisWeek).toBe(4);
  });
  it('nothing sent yet: no lines, no finished', () => {
    expect(sendingModel({ pushes: [] })).toMatchObject({ lines: [], finished: [], finishedThisWeek: 0, failed: 0 });
  });
});

describe('the Review chips', () => {
  it('the five VDP review kinds have chip labels', () => {
    expect(['vdp_identity', 'vdp_value', 'vdp_asset', 'vdp_wrong', 'vdp_ae', 'vdp_new_company'].map((k) => kindLabelOf('vdp', k as never))).toEqual(['Company', 'Needs a value', 'Asset', 'Looks wrong', 'AE', 'New company']);
  });
  it('the last AE reason is the server’s wording', () => {
    expect(LAST_AE_REASON).toBe('A VDP needs one AE: add the new one first.');
  });
});
