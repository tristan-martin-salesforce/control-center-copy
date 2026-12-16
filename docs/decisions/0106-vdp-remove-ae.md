# D-106: Daily Review, phase 3: the VDP lane, Remove AE, and the push history

- **Status:** Accepted 2026-12-02 (owner brief). **Built:** chunk A (data and routes); the UI is chunk B.
- **Date:** 2026-12-02
- **Source:** owner: VDP work is one-line rows per VDP ("N open"); an AE who left cannot be taken off; the Sending lane has no history.

## Context
- VDP's `set_vdp_owners` replaces a role's whole list; `[]` is valid, nothing needs an AE at write time, and ONE unknown or deactivated email fails the whole call with nothing saved. Until now the app only filled an empty role or added the forecast's AE.
- The Review queue's VDP row was company-level (`vdp_change`), not answerable in place.

## Decision
- **Remove AE** (`removeVdpAe`, stage-class): one `set_vdp_owners` item, the live AE list minus one email, guarded on that live list (`before`, the adapter's live check), the TA not sent. Only the user's click: no gap suggests it, autopilot's Outbox door refuses any item that removes a person, a read never withdraws a staged one. Product rule stricter than VDP's: never the last AE ("add the new one first"). A staged AE item for the same VDP (built on the list VDP still has) is folded in: one full-list item, the old one discarded.
- The live check treats a removal as done once the person is gone; the read-back requires the email ABSENT. An AE item names an email VDP never showed the app.
- **VDP rows in the review** (`reviewScope: vdp`, kind `vdp_change`, `reviewKind` `vdp_identity | vdp_value | vdp_asset | vdp_wrong | vdp_ae`): accepting stages an Outbox item (or saves a mapping, or sets a candidate status) and never pushes. A value you type goes on the decide as `values`. Autopilot's items and handoffs are not questions.
- `pushHistory` (derived from the push runs): per push `running | needs_fix | done`, counts, failures with errors, and `finishedThisWeek` (rolling 7 days).

## Consequences
- Nothing is sent: every accept is a draft or a local mapping; the push stays the user's click (*tenet: Nothing leaves without approval*).
- An undo of a staged item is rejecting its draft; the audit entries of drafts are not undoable.
- Remove AE can leave a VDP without the app's own suggested AE until the add is staged: the fold keeps the call VDP receives valid.

## Supersedes
Nothing. Extends D-104, D-60 and D-69 (VD-30).
