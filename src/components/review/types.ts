/**
 * The Daily Review's row types. The engine's fields (question, evidence, suggestion, choices, batchKey, batchWhy,
 * estimateSec, reviewTier, reviewScope) are in the contract (src/contract/needs.ts, D-104), all optional, so a row
 * without them still reviews (model.ts falls back to the row's title, why, verbs and source).
 */
import type { NeedChoice, NeedEvidence, NeedRow, NeedSuggestion, ReviewScope } from '@/contract';

export type { ReviewScope };
export type ReviewNeedRow = NeedRow;
export type ReviewEvidence = NeedEvidence;
export type ReviewChoice = NeedChoice;
export type ReviewSuggestion = NeedSuggestion;

/** The page's tabs: every row, or one scope's. */
export type ReviewTab = 'all' | 'time' | 'org62' | 'vdp';
