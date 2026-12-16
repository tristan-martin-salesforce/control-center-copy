/**
 * dc_suggestion: one row per Deal Contribution the attribution engine suggests (GET /attribution/dc-suggestions,
 * state new), with Activity ▸ Needs you's verbs (src/components/time/DcSuggestions.tsx): Accept (drafts a DC request on
 * your next logging canvas; nothing goes to Org62 until you Apply it), Edit (the split, on Activity) and Reject. One
 * whose split another architect holds asks for the split first, so its primary verb is Edit. A persona without DCs
 * (an AE, D-55) gets none.
 */
import type { DcSuggestion, NeedRow } from '@/contract';
import { batchKeyOf, clip, ESTIMATE_SEC, evidenceKindOf, evidenceOf } from '../review';
import { callVerb, isSnoozed, needRow, sinceOf, verb } from '../row';
import type { NeedProvider, NeedsContext } from '../types';
import { KIND_URGENCY } from '../urgency';

const HREF = '/activity?view=needs';
const money = (n: number | null) => (n === null ? null : n >= 1_000_000 ? `$${Math.round(n / 100_000) / 10}M` : n >= 1000 ? `$${Math.round(n / 1000)}k` : `$${n}`);

function rowOf(s: DcSuggestion, ctx: NeedsContext): NeedRow {
  const p = { id: s.id };
  const split = s.splitPercent;
  const accept = callVerb({ id: 'accept', label: split ? `Claim ${split}%` : 'Claim', kbd: 'a', primary: split !== null, route: 'decideDcSuggestion', params: p, body: { decision: 'accept' }, undoable: true, feature: 'dealContributions' });
  const edit = verb({ id: 'edit', label: split ? 'Edit split' : 'Agree the split', kbd: 'e', primary: split === null, href: HREF, feature: 'dealContributions' });
  const reject = callVerb({ id: 'reject', label: 'Reject', kbd: 'x', route: 'decideDcSuggestion', params: p, body: { decision: 'reject' }, undoable: true, feature: 'dealContributions' });
  const ev = s.evidence.find((e) => !!e.url);
  return needRow({
    kind: 'dc_suggestion',
    sourceId: s.id,
    title: `Claim a DC on ${s.oppName}`,
    why: [s.reasons[0]?.text ?? null, money(s.amount), s.groupSize > 1 ? `${s.sharePercent}% of the work` : null, split === null ? 'another architect holds a DC: agree the split' : null].filter(Boolean).join(' · '),
    account: s.accountId || s.accountName ? { id: s.accountId, label: s.accountName ?? s.oppName, href: s.accountId ? `/deals/${s.accountId}` : null } : null,
    opp: { id: s.oppId, label: s.oppName, href: null },
    verbs: split === null ? [edit, reject] : [accept, edit, reject],
    groupKey: 'deal',
    urgency: KIND_URGENCY.dc_suggestion,
    since: sinceOf([...s.evidence.map((e) => e.at)], ctx.nowMs),
    source: ev?.url ? { label: ev.label, url: ev.url } : null,
    estimateMin: 1,
    confidence: s.preTicked ? 'sure' : 'likely',
    subject: `opp:${s.oppId}`,
    // Daily Review (D-104): one question, its evidence, the claim as the suggestion; a DC is money (tier 1, Org62 lane)
    question: split === null ? `Agree a split for the DC on ${s.oppName}?` : `Claim ${split}% of the DC on ${s.oppName}?`,
    evidence: evidenceOf([
      ...(s.evidence ?? []).slice(0, 4).map((e) => ({ label: e.label, url: e.url ?? null, at: e.at ?? null, kind: evidenceKindOf(e.label) })),
      ...(s.reasons ?? []).slice(1, 3).map((r) => ({ label: 'Why', detail: clip(r.text), kind: 'other' as const })),
      (s.context?.dcs ?? []).length ? { label: 'Other DCs on it', detail: clip(s.context!.dcs.map((d) => `${d.ownerName}${d.split ? ` ${d.split}%` : ''}`).join(', ')), kind: 'org62' as const } : null,
    ]),
    suggestion: { label: split ? `Claim ${split}%` : 'Agree the split first', why: s.reasons?.[0]?.text ?? 'The engine found your work on this opp', confidence: split === null ? 'unsure' : s.preTicked ? 'sure' : 'likely' },
    choices: [],
    batchKey: batchKeyOf('dc_suggestion', s.accountId ?? s.accountName, s.groupSize > 1 ? `group:${s.groupKey}` : null, s.oppId),
    batchWhy: null,
    estimateSec: ESTIMATE_SEC.dc_suggestion,
    reviewTier: 1,
    reviewScope: 'org62',
  });
}

export const dcSuggestionProvider: NeedProvider = {
  kind: 'dc_suggestion',
  feature: 'dealContributions',
  run(ctx) {
    const d = ctx.dc;
    if (!d?.enabled) return [];
    return d.suggestions.filter((s) => s.state === 'new' && !isSnoozed(ctx, 'dc_suggestion', s.id)).map((s) => rowOf(s, ctx));
  },
};
