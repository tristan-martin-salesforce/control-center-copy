/**
 * The Daily Review (D-104): the ranker, the review fields each provider fills (DC, use case, the per-activity-row time
 * questions), a decide that carries a choiceId, and GET /needs?scope= on the mock. Fakes only.
 */
import { describe, expect, it } from 'vitest';
import { DecideNeedRowRequest, NeedRow } from '@/contract';
import { planNeedDecision } from '@/engines/needs/decide';
import { dcSuggestionProvider } from '@/engines/needs/providers/dc';
import { useCaseCandidateProvider } from '@/engines/needs/providers/use-cases';
import { annotateBatches, batchKeyOf, clip } from '@/engines/needs/review';
import { reviewQueue, reviewTotals, withoutDuplicatedMissed } from '@/engines/needs/review-order';
import type { NeedsContext } from '@/engines/needs/types';
import { ctxOf } from './fixtures';

const NOW = '2026-11-18T17:00:00.000Z';
const short = (r: NeedRow) => r.id.replace(/^time_ready_to_log:/, '');
const row = (id: string, over: Partial<NeedRow> = {}): NeedRow =>
  NeedRow.parse({ id: id.includes(':') ? id : `time_ready_to_log:${id}`, kind: 'time_ready_to_log', title: id, why: '', verbs: [{ id: 'open', label: 'Open', primary: true, href: '/x' }], groupKey: 'admin', urgency: 0.4, since: NOW, ...over });

describe('withoutDuplicatedMissed', () => {
  it('drops the standing triage guess about an opp the missed_opp row names, and nothing else', () => {
    const guess = (id: string, subject: string | null) => row(`triage_guess:${id}`, { kind: 'triage_guess', subject });
    const missed = row('dc_suggestion:missed:m1', { kind: 'dc_suggestion', reviewKind: 'missed_opp', subject: 'opp:o1' });
    const base = [guess('g1', 'opp:o1'), guess('g2', 'opp:o2'), guess('g3', 'item:w1'), guess('g4', null), row('t1')];
    expect(withoutDuplicatedMissed(base, [missed]).map((r) => r.id)).toEqual(['triage_guess:g2', 'triage_guess:g3', 'triage_guess:g4', 'time_ready_to_log:t1']);
    expect(withoutDuplicatedMissed(base, [row('t2')]).map((r) => r.id)).toEqual(base.map((r) => r.id));
  });
});

describe('reviewQueue: the ranker', () => {
  it('tier first, then external before internal, then account, series, date; stable on ties', () => {
    const rows = [
      row('t3', { reviewTier: 3 }),
      row('internal', { reviewTier: 2, batchKey: batchKeyOf('time_ready_to_log', null, null, 'internal') }),
      row('zeta', { reviewTier: 2, account: { id: 'z', label: 'Zeta', href: null } }),
      row('acme-b', { reviewTier: 2, account: { id: 'a', label: 'acme', href: null }, batchKey: 'time_ready_to_log|a|series:b|o1', since: '2026-11-10T10:00:00.000Z' }),
      row('acme-a-late', { reviewTier: 2, account: { id: 'a', label: 'Acme', href: null }, batchKey: 'time_ready_to_log|a|series:a|o1', since: '2026-11-12T10:00:00.000Z' }),
      row('acme-a-early', { reviewTier: 2, account: { id: 'a', label: 'Acme', href: null }, batchKey: 'time_ready_to_log|a|series:a|o1', since: '2026-11-11T10:00:00.000Z' }),
      row('money', { reviewTier: 1 }),
      row('overdue', { reviewTier: 0 }),
      row('tie-1', { reviewTier: 2, account: { id: 'q', label: 'Qux', href: null } }),
      row('tie-2', { reviewTier: 2, account: { id: 'q', label: 'Qux', href: null } }),
    ];
    const ids = reviewQueue(rows, 'all').map(short);
    expect(ids).toEqual(['overdue', 'money', 'acme-a-early', 'acme-a-late', 'acme-b', 'tie-1', 'tie-2', 'zeta', 'internal', 't3']);
    expect(reviewQueue([...rows].reverse(), 'all').map(short).filter((i) => i.startsWith('tie'))).toEqual(['tie-2', 'tie-1']);
  });

  it('a scope keeps its lane; kinds without fields take their defaults (DC: Org62, tier 1, 30 s)', () => {
    const dc = row('dc_suggestion:x', { kind: 'dc_suggestion' });
    const uc = row('use_case_candidate:y', { kind: 'use_case_candidate' });
    const t = row('time_ready_to_log:z');
    const all = [t, uc, dc];
    expect(reviewQueue(all, 'org62').map((r) => r.id)).toEqual(['dc_suggestion:x']);
    expect(reviewQueue(all, 'vdp').map((r) => r.id)).toEqual(['use_case_candidate:y']);
    expect(reviewQueue(all, 'time').map(short)).toEqual(['z']);
    const ranked = reviewQueue(all, 'all');
    expect(ranked[0]).toMatchObject({ id: 'dc_suggestion:x', reviewTier: 1, reviewScope: 'org62', estimateSec: 30 });
    expect(reviewTotals(ranked)).toEqual({ estimateSec: 80, byScope: { org62: { count: 1, estimateSec: 30 }, time: { count: 1, estimateSec: 20 }, vdp: { count: 1, estimateSec: 30 } } });
  });

  it('rows alike share a batchKey, and batchWhy names why (series beats account; a row alone has none)', () => {
    const k = (a: string, s: string | null, t: string) => batchKeyOf('time_ready_to_log', a, s, t);
    const out = annotateBatches([row('a', { batchKey: k('A', 'series:w', 'o1') }), row('b', { batchKey: k('A', 'series:w', 'o1') }), row('c', { batchKey: k('A', null, 'o2') }), row('d', { batchKey: k('A', null, 'o2') }), row('e', { batchKey: k('B', null, 'o3') })]);
    expect(out.map((r) => r.batchWhy)).toEqual(['same recurring series', 'same recurring series', 'same account', 'same account', null]);
    expect(k('A', null, 'o|9')).toBe('time_ready_to_log|A|none|o/9');
  });

  it('clip: at most 160 characters on a word, with an ellipsis; nothing for empty text', () => {
    const long = 'We agreed the Data 360 roadmap covers identity resolution first and then segments, activation next quarter. '.repeat(4);
    const c = clip(long)!;
    expect(c.length).toBeLessThanOrEqual(160);
    expect(c.endsWith('…')).toBe(true);
    expect(clip('  short  note ')).toBe('short note');
    expect(clip('   ')).toBeNull();
  });
});

describe('dc_suggestion review fields', () => {
  const s = (id: string, over: Record<string, unknown> = {}) => ({ id, oppId: `o-${id}`, oppName: `Opp ${id}`, accountId: 'a1', accountName: 'ACME', amount: 250000, groupKey: 'g1', groupSize: 1, sharePercent: 100, splitPercent: 100, preTicked: true, state: 'new', reasons: [{ code: 'team', text: 'On the opp team' }, { code: 'calls', text: 'Two calls in 4 weeks' }], evidence: [{ label: 'Gemini notes · Kickoff', url: 'https://docs.example/n', at: '2026-11-10T10:00:00.000Z' }, { label: '#acme-ext', url: null, at: '2026-11-11T10:00:00.000Z' }], ...over });
  it('question, evidence (typed), the claim as the suggestion, tier 1 in the Org62 lane, 30 s', () => {
    const dc = { enabled: true, suggestions: [s('a'), s('b', { splitPercent: null, preTicked: false, groupSize: 2 })] } as unknown as NeedsContext['dc'];
    const rows = dcSuggestionProvider.run(ctxOf({ dc }));
    rows.forEach((r) => NeedRow.parse(r));
    expect(rows[0]).toMatchObject({ question: 'Claim 100% of the DC on Opp a?', reviewTier: 1, reviewScope: 'org62', estimateSec: 30, suggestion: { label: 'Claim 100%', why: 'On the opp team', confidence: 'sure' }, batchKey: 'dc_suggestion|a1|none|o-a' });
    expect(rows[0]!.evidence!.map((e) => e.kind)).toEqual(['note', 'slack', 'other']);
    expect(rows[1]).toMatchObject({ question: 'Agree a split for the DC on Opp b?', suggestion: { confidence: 'unsure' }, batchKey: 'dc_suggestion|a1|group:g1|o-b' });
  });
});

describe('use_case_candidate review fields', () => {
  const alt = (oppId: string) => ({ oppId, name: `Opp ${oppId}`, accountName: 'ACME', why: 'Two meetings this month' });
  const c = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    title: `UC ${id}`,
    problem: 'Slow service',
    status: 'suggested',
    accountId: 'a1',
    accountName: 'ACME',
    oppId: 'o1',
    oppName: 'Expansion',
    confidence: 0.9,
    needsPick: false,
    why: ['Named in the meeting'],
    alternates: [],
    evidence: [{ kind: 'gemini_note', label: 'Gemini notes', url: 'https://docs.example/n', at: '2026-11-15T10:00:00.000Z', quote: 'We want one profile for every customer. '.repeat(8) }],
    ...over,
  });
  it('a sure candidate: question, quote-clipped evidence, suggestion, no alternates; tier 2 in the VDP lane', () => {
    const useCases = { enabled: true, candidates: [c('a')] } as unknown as NeedsContext['useCases'];
    const [r] = useCaseCandidateProvider.run(ctxOf({ useCases }));
    NeedRow.parse(r);
    expect(r).toMatchObject({ question: 'Add the use case "UC a" to Expansion?', reviewTier: 2, reviewScope: 'vdp', estimateSec: 30, suggestion: { label: 'Expansion', confidence: 'sure' }, choices: [], batchKey: 'use_case_candidate|a1|none|o1' });
    expect(r!.evidence![0]).toMatchObject({ kind: 'note', url: 'https://docs.example/n' });
    expect(r!.evidence![0]!.detail!.length).toBeLessThanOrEqual(160);
  });
  it('an unsure one offers the alternates (top 3, not the suggested opp) through an Add that is not primary', () => {
    const useCases = { enabled: true, candidates: [c('b', { needsPick: true, confidence: 0.4, alternates: [alt('o1'), alt('o2'), alt('o3'), alt('o4'), alt('o5')] })] } as unknown as NeedsContext['useCases'];
    const [r] = useCaseCandidateProvider.run(ctxOf({ useCases }));
    NeedRow.parse(r);
    expect(r!.question).toBe('Which opp is the use case "UC b" for?');
    expect(r!.suggestion!.confidence).toBe('unsure');
    expect(r!.choices!.map((x) => x.id)).toEqual(['opp:o2', 'opp:o3', 'opp:o4']);
    expect(r!.verbs.find((v) => v.primary)).toMatchObject({ id: 'edit', call: null });
    const plan = planNeedDecision(r!, { verb: 'accept', choiceId: 'opp:o3' });
    expect(plan).toMatchObject({ ok: true, plan: { route: 'decideUseCaseCandidate', input: { params: { id: 'b' }, body: { decision: 'accept', oppId: 'o3' } } } });
  });
});

describe('the NeedRow contract (D-104)', () => {
  const legacy = { id: 'triage_guess:x', kind: 'triage_guess', title: 't', why: 'w', verbs: [{ id: 'accept', label: 'Accept', primary: true }], groupKey: 'today', urgency: 0.5, since: NOW };
  it('a row without the review fields still parses (they are all optional)', () => {
    const r = NeedRow.parse(legacy);
    for (const k of ['question', 'evidence', 'suggestion', 'choices', 'batchKey', 'batchWhy', 'estimateSec', 'reviewTier', 'reviewScope']) expect(r).not.toHaveProperty(k);
  });
  it('bounds: at most 6 evidence, at most 3 choices, a tier 0-3, a known scope and batchWhy', () => {
    const ev = { label: 'x', kind: 'note' };
    expect(() => NeedRow.parse({ ...legacy, evidence: Array(7).fill(ev) })).toThrow();
    expect(NeedRow.parse({ ...legacy, evidence: Array(6).fill(ev) }).evidence).toHaveLength(6);
    const ch = { id: 'a', label: 'A', verb: 'accept' };
    expect(() => NeedRow.parse({ ...legacy, choices: Array(4).fill(ch) })).toThrow();
    expect(() => NeedRow.parse({ ...legacy, reviewTier: 4 })).toThrow();
    expect(() => NeedRow.parse({ ...legacy, reviewScope: 'other2' })).toThrow();
    expect(() => NeedRow.parse({ ...legacy, batchWhy: 'same colour' })).toThrow();
    expect(() => NeedRow.parse({ ...legacy, evidence: [{ label: 'x', kind: 'fax' }] })).toThrow();
    expect(NeedRow.parse({ ...legacy, suggestion: null, batchKey: null, batchWhy: null }).suggestion).toBeNull();
  });
  it('the decide body takes a choiceId with any verb', () => {
    expect(DecideNeedRowRequest.parse({ verb: 'accept', choiceId: 'opp:006xx' })).toEqual({ verb: 'accept', choiceId: 'opp:006xx' });
  });
});
