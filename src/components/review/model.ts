/**
 * The Daily Review's derivations, pure (tested in tests/review/model.test.ts): which rows can be walked, their tab,
 * a card's content with fallbacks for rows that lack the new fields, "~7 min left", and the rows that "go together".
 */
import { KIND_LABEL, estimateText, hrefOf, panelEntityOf, reviewVerbs } from '@/components/needs/model';
import type { NeedsScope } from '@/contract';
import type { PanelEntity } from '@/components/shell/panel';
import type { Tone } from '@/ui';
import type { ReviewChoice, ReviewEvidence, ReviewNeedRow, ReviewScope, ReviewSuggestion, ReviewTab } from './types';

/** The scope the page asks GET /needs for (the engine's "today's review" slice). */
export const REVIEW_SCOPE: NeedsScope = 'all';

export const REVIEW_TABS: ReadonlyArray<{ value: ReviewTab; label: string }> = [
  { value: 'all', label: 'Everything' },
  { value: 'time', label: 'Time' },
  { value: 'org62', label: 'Org62' },
  { value: 'vdp', label: 'VDP' },
];

/** The evidence row that is read-only hours (the engine labels it so). */
export const DURATION_LABEL = 'Duration';

/** Seconds a decision takes when the row does not say (a glance and one key). */
export const DEFAULT_SEC = 30;

export function scopeOf(row: Pick<ReviewNeedRow, 'kind' | 'reviewScope'>): ReviewScope {
  if (row.reviewScope) return row.reviewScope;
  switch (row.kind) {
    case 'time_ready_to_log':
      return 'time';
    case 'dc_suggestion':
    case 'use_case_candidate':
      return 'org62';
    case 'vdp_change':
      return 'vdp';
    default:
      return 'other';
  }
}

/** A row's up-to-three choices: its own, else the choices of an `answer` verb (a mapping question). */
export function choicesOf(row: Pick<ReviewNeedRow, 'choices' | 'verbs'>): ReviewChoice[] {
  if (row.choices?.length) return row.choices.slice(0, 3);
  const answer = row.verbs.find((v) => v.id === 'answer' && v.choices?.length);
  return (answer?.choices ?? []).slice(0, 3).map((c) => ({ id: c.id, label: c.label, verb: 'answer' }));
}

export const canApprove = (row: Pick<ReviewNeedRow, 'verbs'>): boolean => !!reviewVerbs(row).approve;

/**
 * A row the review can walk: a verb it decides here (`a`), choices to pick (1-3), or a row the engine put in the review
 * (it has a `reviewScope`: one with no suggestion yet is answered with E, in the Details panel). A page of its own
 * (Review a draft in the Outbox) stays in the lists.
 */
export function isReviewable(row: ReviewNeedRow): boolean {
  return canApprove(row) || choicesOf(row).length > 0 || !!row.reviewScope;
}

/**
 * Backfill: a VDP question with nothing from this week behind it (engine tier 3). Today's rows are walked first; the
 * backfill waits behind a choice ("Start backfill") and is never counted in today's number.
 */
export const isBackfill = (row: Pick<ReviewNeedRow, 'kind' | 'reviewScope' | 'reviewTier'>): boolean => row.reviewTier === 3 && scopeOf(row) === 'vdp';
export const todayRows = (rows: readonly ReviewNeedRow[]): ReviewNeedRow[] => rows.filter((r) => !isBackfill(r));
export const backfillRows = (rows: readonly ReviewNeedRow[]): ReviewNeedRow[] => rows.filter(isBackfill);
/** "Backfill · 41 older items": the divider's words. */
export const backfillLabel = (n: number): string => `Backfill · ${n} older ${n === 1 ? 'item' : 'items'}`;

export const reviewableRows = (rows: readonly ReviewNeedRow[]): ReviewNeedRow[] => rows.filter(isReviewable);

export function rowsInTab(rows: readonly ReviewNeedRow[], tab: ReviewTab): ReviewNeedRow[] {
  return tab === 'all' ? [...rows] : rows.filter((r) => scopeOf(r) === tab);
}

/** Today's rows per tab (the backfill is counted apart, `backfillRows`). */
export function tabCounts(rows: readonly ReviewNeedRow[]): Record<ReviewTab, number> {
  const t = todayRows(rows);
  return { all: t.length, time: rowsInTab(t, 'time').length, org62: rowsInTab(t, 'org62').length, vdp: rowsInTab(t, 'vdp').length };
}

export function estimateSecOf(row: Pick<ReviewNeedRow, 'estimateSec' | 'estimateMin'>): number {
  if (row.estimateSec != null && row.estimateSec > 0) return row.estimateSec;
  if (row.estimateMin != null && row.estimateMin > 0) return row.estimateMin * 60;
  return DEFAULT_SEC;
}

/** Whole minutes still to spend on these rows (at least 1 while any are left). */
export function minutesLeft(rows: readonly ReviewNeedRow[]): number {
  if (!rows.length) return 0;
  return Math.max(1, Math.round(rows.reduce((s, r) => s + estimateSecOf(r), 0) / 60));
}

export const minutesLeftText = (rows: readonly ReviewNeedRow[]): string | null => (rows.length ? `~${minutesLeft(rows)} min left` : null);

/**
 * The one number for "how many decisions are waiting": the Review page's progress, the sidebar's Review count, Home's
 * "Review today" and To log's button all read it, so they never disagree (tests/ui/counts-parity.test.ts).
 */
export const reviewCount = (rows: readonly ReviewNeedRow[] | undefined): number => (rows ? todayRows(rows).length : 0);

/**
 * The number Home's "Needs you" and the sidebar's Home entry show: the Review's today count once the review has loaded
 * (so they equal the Review entry and the Review page), else the standing queue's own total while it loads.
 */
export const needsYouCount = (review: readonly ReviewNeedRow[] | undefined, standingTotal: number | undefined): number | undefined => (review ? reviewCount(review) : standingTotal);

/**
 * The standing queue without the one-line company rows ("Update the Acme VDP") of the VDPs the review asks item questions
 * of: the review dropped them (`withoutDuplicatedVdpChanges`), so Home does not list them as waiting either.
 */
export function withoutReviewedVdp(standing: readonly ReviewNeedRow[], review: readonly ReviewNeedRow[] | undefined): ReviewNeedRow[] {
  const covered = new Set((review ?? []).filter((r) => r.kind === 'vdp_change' && r.reviewKind && r.reviewKind !== 'vdp_identity' && (r.subject?.startsWith('vdp:') || r.subject?.startsWith('new:'))).map((r) => `vdp_change:${r.subject}`));
  return covered.size ? standing.filter((r) => !(r.kind === 'vdp_change' && !r.reviewKind && covered.has(r.id))) : [...standing];
}

/** "Review today · 23 · ~7 min": the Home entry. */
export const reviewTodayLabel = (rows: readonly ReviewNeedRow[]): string => `Review today · ${reviewCount(rows)} · ~${minutesLeft(todayRows(rows))} min`;

/** Colour is state: act (brand), ready (ok), at risk (warn). Never per account or source. */
export function toneOf(row: Pick<ReviewNeedRow, 'kind' | 'suggestion'>): Tone {
  if (row.suggestion?.confidence === 'unsure') return 'warn';
  switch (row.kind) {
    case 'dc_suggestion':
    case 'resolution_confirm':
      return 'ok';
    case 'spend_ask':
    case 'reopen_review':
      return 'warn';
    default:
      return 'brand';
  }
}

/** The card's "Account · Opp" line: the opp without its account prefix ("Acme – Data 360" under Acme). */
export function whereLine(row: Pick<ReviewNeedRow, 'account' | 'opp'>): string | null {
  const acct = row.account?.label ?? null;
  let opp = row.opp?.label ?? null;
  if (acct && opp) {
    const at = opp.indexOf(' – ');
    if (at > 0 && opp.slice(0, at).trim() === acct) opp = opp.slice(at + 3);
  }
  return [acct, opp].filter(Boolean).join(' · ') || null;
}

/** Chip words for the Org62 kinds the engine adds (event corrections, not-found re-logs, missed); any other new kind is humanized. */
const NEW_KIND_LABEL: Readonly<Record<string, string>> = { event_correction: 'Event fix', not_found_relog: 'Re-log', missed: 'Missed' };

/** The chip for the Org62 review rows, which reuse a time or dc kind and tell themselves apart by `reviewKind`. */
// Phase 3 adds the five VDP kinds to the contract (another agent); until it lands they are plain strings here
const REVIEW_KIND_LABEL: Readonly<Record<string, string>> = { event_correction: 'Event correction', not_in_org62: 'Not in Org62', missed_opp: 'Missed opp', vdp_identity: 'Company', vdp_value: 'Needs a value', vdp_asset: 'Asset', vdp_wrong: 'Looks wrong', vdp_ae: 'AE', vdp_new_company: 'New company' };

/** A kind's chip: the row's `reviewKind` label when it has one, else the known label, else a plain-words form of the id. */
export function kindLabelOf(kind: string, reviewKind?: ReviewNeedRow['reviewKind']): string {
  if (reviewKind && REVIEW_KIND_LABEL[reviewKind as string]) return REVIEW_KIND_LABEL[reviewKind as string]!;
  const known = (KIND_LABEL as Readonly<Record<string, string>>)[kind] ?? NEW_KIND_LABEL[kind];
  if (known) return known;
  const words = kind.replace(/_/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Review';
}

/** The tab a URL asks for (?tab=org62); anything else is Everything. */
export function tabFromQuery(value: string | null | undefined): ReviewTab {
  return REVIEW_TABS.some((t) => t.value === value) ? (value as ReviewTab) : 'all';
}

/** The page's URL for a tab: Everything is the bare /review. */
export const hrefForTab = (tab: ReviewTab): string => (tab === 'all' ? '/review' : `/review?tab=${tab}`);

export interface DecisionCardModel {
  kindLabel: string;
  tone: Tone;
  where: string | null;
  question: string;
  evidence: ReviewEvidence[];
  suggestion: ReviewSuggestion | null;
  choices: ReviewChoice[];
}

/** What a card shows. A row without the new fields shows its title, its why, its source and its estimate. */
export function cardOf(row: ReviewNeedRow): DecisionCardModel {
  let evidence: ReviewEvidence[] = row.evidence ?? [];
  if (!evidence.length) {
    if (row.why) evidence = [...evidence, { label: 'Why', detail: row.why, kind: 'note' }];
    if (row.source) evidence = [...evidence, { label: 'Source', detail: row.source.label, url: row.source.url, kind: 'other' }];
    const est = estimateText(row.estimateMin);
    if (est) evidence = [...evidence, { label: DURATION_LABEL, detail: est, kind: 'other' }];
  }
  return { kindLabel: kindLabelOf(row.kind, row.reviewKind), tone: toneOf(row), where: whereLine(row), question: row.question?.trim() || row.title, evidence, suggestion: row.suggestion ?? null, choices: choicesOf(row) };
}

/** "Apply to the N like it": the pending rows that share this row's batchKey (this row included), only ones `a` can take. */
export function likeRows(row: ReviewNeedRow, pending: readonly ReviewNeedRow[]): ReviewNeedRow[] {
  if (!row.batchKey || !canApprove(row)) return [row];
  const same = pending.filter((r) => r.batchKey === row.batchKey && canApprove(r));
  return same.some((r) => r.id === row.id) ? same : [row, ...same];
}

export const likeWhy = (row: Pick<ReviewNeedRow, 'batchWhy'>): string | null => row.batchWhy ?? null;

/** A row in the "like it" list: its title and what it costs. */
export function describeLike(row: ReviewNeedRow): string {
  const est = estimateText(row.estimateMin);
  return est ? `${row.title} · ${est}` : row.title;
}

export type OpenTarget = { to: 'panel'; entity: PanelEntity } | { to: 'href'; href: string } | { to: 'url'; url: string } | null;

/** `o` and `e`: the row's Details in the side panel, else its page, else its source link. */
export function openTargetOf(row: ReviewNeedRow): OpenTarget {
  // a time question is one activity row: its Details panel is the existing opp picker and editor
  if (row.subject?.startsWith('activity:')) return { to: 'panel', entity: { kind: 'activity_entry', id: row.subject.slice('activity:'.length), label: row.title } };
  const entity = panelEntityOf(row);
  if (entity) return { to: 'panel', entity };
  const href = hrefOf(row);
  if (href) return { to: 'href', href };
  return row.source ? { to: 'url', url: row.source.url } : null;
}

/** An evidence time for display ("Mon, Dec 1"); text that is not a date is shown as given. */
export function whenText(at: string | null | undefined): string | null {
  if (!at) return null;
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}
