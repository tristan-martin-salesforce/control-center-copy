# D-105: Daily Review, phase 2: the Org62 lane, settled rows, and one answer for the rows like it

- **Status:** Accepted 2026-12-02 (owner brief, from the 96-row logging pass). **Built:** chunk A (data and routes); the UI is chunk B.
- **Date:** 2026-12-02
- **Source:** owner: every miss was "no opp found", never a wrong opp; hours were never edited; ~65 of 96 rows were approved unchanged; 22 internal evidence rows were rubber-stamped; each correction made a narrow keyword rule (19 rules, each used once) and the same opp was set on 5 rows one by one.

## Context
- D-104 made the time lane one question at a time. The Org62 lane (corrections, rows Org62 lacks, missed opps) still lived on three pages, and a correct row still cost a decision.
- A correction taught a title word, so the next row of the same meeting asked again.

## Decision
- **Org62 lane.** `GET /needs?scope=org62|all` also carries Event corrections (`patchEventUpdate`), rows not found in Org62 (`resolveActivity`: Log again / Leave out) and missed opps (`claimMissed` / `dismissMissed` with a reason). They ride the existing kinds (`time_ready_to_log`, `dc_suggestion`; ids `update:`, `relog:`, `missed:`) and say which they are in `reviewKind`; only a scoped review raises them, so the standing queue and its counts do not move. Each is decided through `decideNeedRow` onto its page's own route (audit, Undo where the route has one).
- **Settled rows.** `GET /time/settled` names the proposals nothing needs asking about: on an opp or Internal the engine itself set, not a guess, nothing flagged (`looksRight`); and low-value internal evidence (`internal`, by day). `POST /time/settled/approve` approves them in ONE change set.
- **One answer, the rows like it.** A pick now teaches the broadest true rule: the recurring series; else account + attendee domain (the rule names the opp; a second opp generalizes it to the account); a title word only when nothing else is there. `GET /time/correction/preview` lists the other proposed rows that rule would move; `POST /time/correction` sets the opp on the row and those rows in ONE change set (the row teaches, the others do not, so rules do not inflate).
- Rows carry `attendeeDomains` (derived on read); a time question's batch key uses the series, else the domain.

## Consequences
- Nothing is sent: every route is a local, audited change; the Org62 and canvas writes stay on their Apply paths (*tenet: Nothing leaves without approval*).
- A learned rule is an engine change: `docs/engines/CHANGELOG.md`.

## Supersedes
Nothing. Extends D-104.
