/**
 * use_case_candidate: one row per use case the app noticed and waits on you (GET /use-cases/candidates: suggested or
 * edited; src/engines/use-cases), with the verbs Activity's list runs: Add (POST /use-cases/candidates/:id accept:
 * drafts the VDP create_use_case Outbox item and puts an Org62 row on the next logging canvas; nothing leaves until
 * you approve and Apply them), Edit (on Activity, where the opp picker and the fields are) and Not a use case. One the
 * engine is unsure of the opp for asks for the pick first, so its primary verb is Edit.
 */
import type { NeedChoice, NeedEvidence, NeedRow, UseCaseCandidate } from '@/contract';
import { batchKeyOf, clip, ESTIMATE_SEC, evidenceOf } from '../review';
import { callVerb, isSnoozed, needRow, sinceOf, verb } from '../row';
import type { NeedProvider, NeedsContext } from '../types';
import { KIND_URGENCY } from '../urgency';

const HREF = '/activity?view=usecases';
const EVIDENCE_KIND: Record<UseCaseCandidate['source'], NeedEvidence['kind']> = { gemini_note: 'note', meeting: 'meeting', slack_burst: 'slack', mail_thread: 'mail', manual: 'other' };
const WAITING = new Set<UseCaseCandidate['status']>(['suggested', 'edited']);

function rowOf(c: UseCaseCandidate, ctx: NeedsContext): NeedRow {
  const p = { id: c.id };
  const pick = c.needsPick || !c.oppId;
  const ev = c.evidence.find((e) => !!e.url);
  const p0 = (c.alternates ?? []).filter((a) => a.oppId !== c.oppId).slice(0, 3);
  const choices: NeedChoice[] = p0.map((a) => ({ id: `opp:${a.oppId}`, label: a.name, detail: [a.accountName, a.why].filter(Boolean).join(' · ') || null, verb: 'accept', input: { decision: 'accept', oppId: a.oppId } }));
  // an unsure row has no Add verb of its own (its primary is the pick); the alternates and the suggested opp need one to run through
  const pickAdd = pick && !!c.oppId ? [callVerb({ id: 'accept', label: `Add on ${c.oppName ?? 'the suggested opp'}`, route: 'decideUseCaseCandidate' as const, params: p, body: { decision: 'accept', oppId: c.oppId }, undoable: true, feature: 'vdp' as const })] : [];
  return needRow({
    kind: 'use_case_candidate',
    sourceId: c.id,
    title: `Add use case: ${c.title}`,
    why: [c.oppName ? `on ${c.oppName}` : null, pick ? 'pick the opportunity first' : null, c.problem || null].filter(Boolean).join(' · '),
    account: c.accountName ? { id: c.accountId, label: c.accountName, href: c.accountId ? `/deals/${c.accountId}` : null } : null,
    opp: c.oppName ? { id: c.oppId, label: c.oppName, href: null } : null,
    verbs: [
      ...(pick ? [] : [callVerb({ id: 'accept', label: 'Add', kbd: 'a', primary: true, route: 'decideUseCaseCandidate', params: p, body: { decision: 'accept' }, undoable: true, feature: 'vdp' })]),
      ...pickAdd,
      verb({ id: 'edit', label: pick ? 'Pick the opp' : 'Edit', kbd: 'e', primary: pick, href: HREF, feature: 'vdp' }),
      callVerb({ id: 'reject', label: 'Not a use case', kbd: 'x', route: 'decideUseCaseCandidate', params: p, body: { decision: 'reject', reason: 'not_use_case' }, undoable: true, feature: 'vdp' }),
    ],
    groupKey: 'deal',
    urgency: KIND_URGENCY.use_case_candidate,
    since: sinceOf(c.evidence.map((e) => e.at), ctx.nowMs),
    source: ev?.url ? { label: ev.label, url: ev.url } : null,
    estimateMin: 2,
    confidence: c.confidence >= 0.8 ? 'sure' : c.confidence >= 0.5 ? 'likely' : 'guess',
    question: pick ? `Which opp is the use case "${c.title}" for?` : `Add the use case "${c.title}"${c.oppName ? ` to ${c.oppName}` : ''}?`,
    evidence: evidenceOf(c.evidence.slice(0, 6).map((e) => ({ label: e.label, detail: clip(e.quote), url: e.url ?? null, at: e.at ?? null, kind: EVIDENCE_KIND[e.kind] ?? 'other' }))),
    suggestion: c.oppName ? { label: c.oppName, why: (c.why ?? []).slice(0, 2).join(' · ') || c.problem || 'The engine matched it to this opp', confidence: c.confidence >= 0.8 ? 'sure' : c.confidence >= 0.5 ? 'likely' : 'unsure' } : null,
    choices,
    batchKey: batchKeyOf('use_case_candidate', c.accountId ?? c.accountName, null, c.oppId),
    batchWhy: null,
    estimateSec: ESTIMATE_SEC.use_case_candidate,
    reviewTier: 2,
    reviewScope: 'vdp',
  });
}

export const useCaseCandidateProvider: NeedProvider = {
  kind: 'use_case_candidate',
  feature: 'vdp',
  run(ctx) {
    const u = ctx.useCases;
    if (!u?.enabled) return [];
    return u.candidates.filter((c) => WAITING.has(c.status) && !isSnoozed(ctx, 'use_case_candidate', c.id)).map((c) => rowOf(c, ctx));
  },
};
