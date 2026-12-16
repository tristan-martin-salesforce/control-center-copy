# D-104: Daily Review: one question at a time, ranked, answered through the existing routes

- **Status:** Accepted 2026-12-01 (owner brief). **Built:** Phase 1 chunk A (the data and the order); the one-at-a-time UI is chunk B.
- **Date:** 2026-12-01
- **Source:** owner: "the app is overwhelming; anyone should see what to do next and get through backfill fast"

## Context
- The Needs queue (D-86) lists every fact, but a row such as "N rows need a fix" is not answerable in place, and the
  time lane's answer (which opp?) lives on Activity.
- Each answer already has a route with an audit entry and Undo (`patchActivity`, `decideDcSuggestion`,
  `decideUseCaseCandidate`). What was missing was the question, its evidence, a suggested answer, alternates and an order.

## Decision
- `NeedRow` gains optional fields (no migration): `question`, `evidence` (max 6), `suggestion`, `choices` (max 3),
  `batchKey` / `batchWhy`, `estimateSec`, `reviewTier` (0 overdue logging · 1 money: DCs and opp picks that unlock one ·
  2 this week · 3 backfill) and `reviewScope` (time · org62 · vdp · other).
- `GET /needs?scope=time|org62|vdp|all` is the Daily Review: the standing rows plus **one time question per activity
  row** that cannot log without an answer (replacing the single aggregate time row), ranked by `review-order.ts` (tier,
  external before internal, account, series, date; stable) with seconds in all and per scope. Without `scope` the queue
  is unchanged, so counts, the sidebar and Home do not move.
- A time question's suggestion is the attribution engine's pick; for a customer row it cannot settle, the account's most
  active open opp (hours, meetings, Slack over 4 weeks, then last touch), with two alternates showing last activity.
- `POST /needs/:id/decide` takes `choiceId`: the choice names one of the row's own verbs and overrides its body, so an
  alternate is the same route, one audit entry, one Undo. `patchActivity` joins the dispatchable routes.

## Consequences
- Nothing is sent: every answer is a local, audited change (*tenet: Nothing leaves without approval*). Org62 and VDP
  writes stay on their Outbox Apply paths.
- Tiers are rules over dates and the open DC suggestions, not per-account cases (ENGINES rule 3); each row says why.
- Rundowns are read for the newest 40 questions per review; older rows keep the engine's own top 3.
- Batching (accept "rows like this") is data only here (`batchKey`); the UI chunk decides how to offer it.

## Supersedes
Nothing. Extends D-86 and D-102.
