/**
 * Daily Review helpers the providers share (D-104): clip a quote, a batch key for rows "like it", the per-kind review
 * defaults (scope, tier, seconds) and the batch annotation. Pure; nothing here decides anything.
 */
import type { NeedEvidence, NeedKind, NeedRow, ReviewScope, ReviewTier } from '@/contract';

/** Seconds a review of one row takes, by kind (a time row 20, a DC or use case 30; the rest are short). */
export const ESTIMATE_SEC: Readonly<Record<NeedKind, number>> = {
  time_ready_to_log: 20,
  dc_suggestion: 30,
  use_case_candidate: 30,
  vdp_change: 30,
  triage_guess: 20,
  outbox_draft: 30,
  mapping_question: 20,
  spend_ask: 15,
  resolution_confirm: 15,
  setup_step: 30,
  reopen_review: 20,
};

/** The review lane a kind belongs to: time rows, Org62 writes (DCs) and VDP (use cases, VDP changes), else other. */
export const REVIEW_SCOPE: Readonly<Record<NeedKind, ReviewScope>> = {
  time_ready_to_log: 'time',
  dc_suggestion: 'org62',
  use_case_candidate: 'vdp',
  vdp_change: 'vdp',
  triage_guess: 'other',
  outbox_draft: 'other',
  mapping_question: 'other',
  spend_ask: 'other',
  resolution_confirm: 'other',
  setup_step: 'other',
  reopen_review: 'other',
};

/** The tier a kind takes when its provider gives none: DCs are money (1); everything else is today / this week (2). */
export const DEFAULT_TIER: Readonly<Record<NeedKind, ReviewTier>> = {
  time_ready_to_log: 2,
  dc_suggestion: 1,
  use_case_candidate: 2,
  vdp_change: 2,
  triage_guess: 2,
  outbox_draft: 2,
  mapping_question: 2,
  spend_ask: 2,
  resolution_confirm: 2,
  setup_step: 2,
  reopen_review: 2,
};

/** A quote clipped to `n` characters on a word end, with an ellipsis; null when there is nothing. */
export function clip(text: string | null | undefined, n = 160): string | null {
  const t = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

/** `${kind}|${account|none}|${series|domain|none}|${suggested target}`: rows with one key are answered alike. */
export function batchKeyOf(kind: NeedKind, accountId: string | null | undefined, group: string | null | undefined, target: string | null | undefined): string {
  const seg = (v: string | null | undefined) => (v ? v.replace(/\|/g, '/') : 'none');
  return [kind, seg(accountId), seg(group), seg(target)].join('|');
}

/** Whether a batch key names internal work (its suggested target is `internal`). */
export const isInternalKey = (key: string | null | undefined): boolean => !!key && key.split('|')[3] === 'internal';

/** Keep at most six evidence entries, dropping empty ones. */
export function evidenceOf(list: ReadonlyArray<NeedEvidence | null | undefined>): NeedEvidence[] {
  return list.filter((e): e is NeedEvidence => !!e).slice(0, 6);
}

/**
 * Set `batchWhy` where two or more rows share a key: the same recurring series (or attendee domain) when the key
 * names one, else the same account. A row alone in its key keeps `batchWhy: null`.
 */
export function annotateBatches(rows: readonly NeedRow[]): NeedRow[] {
  const size = new Map<string, number>();
  for (const r of rows) if (r.batchKey) size.set(r.batchKey, (size.get(r.batchKey) ?? 0) + 1);
  return rows.map((r) => {
    if (!r.batchKey) return r;
    if ((size.get(r.batchKey) ?? 0) < 2) return { ...r, batchWhy: null };
    const [, account = 'none', group = 'none'] = r.batchKey.split('|');
    // D-106: VDP rows that would make the same change (same field, same value) share a key with group `change`
    if (group === 'change') return { ...r, batchWhy: 'same change' };
    const why = group !== 'none' ? (group.startsWith('domain:') ? 'same attendee domain' : 'same recurring series') : account !== 'none' ? 'same account' : null;
    return { ...r, batchWhy: why };
  });
}

/** What kind of evidence a label names ("Gemini notes", "#acme-ext", "Gmail · Dana", "Call on Tue", "Org62 opp"): a guess from its words. */
export function evidenceKindOf(label: string): NeedEvidence['kind'] {
  if (/gemini|notes?\b/i.test(label)) return 'note';
  if (/slack|^#|thread/i.test(label)) return 'slack';
  if (/gmail|mail|email/i.test(label)) return 'mail';
  if (/org62|opportunit|\bopp\b|\bdc\b/i.test(label)) return 'org62';
  if (/calendar/i.test(label)) return 'calendar';
  if (/claude|session/i.test(label)) return 'session';
  if (/doc|deck|slides?|sheet|drive/i.test(label)) return 'doc';
  if (/meeting|call|sync|demo|workshop/i.test(label)) return 'meeting';
  return 'other';
}
