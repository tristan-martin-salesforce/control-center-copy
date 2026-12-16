# Findings, December 2026

What the Command Center work from late November to mid December taught us that another repo or team can reuse. Placeholders only: no customer names, record ids, emails or tokens. Decision ids point to `docs/decisions/`; engine changes to `docs/engines/CHANGELOG.md`.

## 1. Reading Org62 headless through the claude.ai connector "Salesforce - Beta" (D-107, D-108)

- **claude.ai connectors do not load** in a Claude Code that runs under an `apiKeyHelper` / gateway. A separate `CLAUDE_CONFIG_DIR`, signed in with `claude auth login --claudeai`, does load them headless. Its Keychain entry is keyed by that dir, so the user's default sign-in is untouched. The app never runs the login; the user does.
- **Build the child env from an allowlist**, never `process.env`: HOME, USER, PATH, TMPDIR, LANG, TZ, `NODE_EXTRA_CA_CERTS`, `CLAUDE_CONFIG_DIR`, `ENABLE_CLAUDEAI_MCP_SERVERS=1`. Unset every `ANTHROPIC_*`, Bedrock variable, `CLAUDE_CODE_OAUTH_TOKEN` and `CLAUDECODE`. **Keep USER**: the Keychain login is keyed on it, and without it the CLI reports "signed out".
- **About 95 connector schemas load** into the run (Gmail, Slack, Drive and others), including a write-capable `dispatch`. Use a deny-by-default PreToolUse hook that allows only `dispatch_readonly` (and `ToolSearch`, which only loads a schema), plus `disallowedTools` for the rest. Any other attempt fails the run.
- **Match the result by `tool_use` id.** `ToolSearch` returns its result first; taking "the first tool result" reads the wrong one.
- On this account the connector exposes only `dispatch_readonly` and `display_widget` in practice. SOQL is a GET of `/services/data/v66.0/query` with `queryParams.q`; follow `nextRecordsUrl`.
- **Cost:** about $0.002 per read on Haiku (one ~8K-token cache write, then cached). Latency is seconds, not one MCP round trip.
- **Agent paths** (Agent SDK runs with strict MCP config) do not load the connector. They get an in-process MCP server with the old server's name and one `soqlQuery {q}` tool whose handler is the nested read above, so skills, prompts, recorders and allowlists did not change (D-108). The nested read's cost is added to the agent run's cost.
- The claude.ai sign-in expires after about 30 days: surface it in Health with the sign-in command as the fix. `CC_ORG62_TRANSPORT=mcp` is the fallback to the old hosted server.

## 2. Open item: book-scope prompts grew after the switch

After moving to the connector, the Org62 book scope's pages grew from about 53k to 68k to 97k tokens per page and reached the 100k long-prompt pricing tier. The REST JSON (a per-record `attributes` block on every row) is bulkier than the old MCP output. Not fixed yet. Candidates: strip `attributes` before the model sees rows, or select fewer fields per page. The runtime rule from 2026-12-01 (`scan-org62@1.7.0`) already stops a prompt-capped current-state scope from splitting its window in time; it reruns once with the long-prompt guard lifted.

## 3. Spend governor

- A hold now asks only once a run is past its hold by an **overrun room**: the larger of $0.25 and 20% of the hold (`CC_SPEND_OVERRUN_FLOOR_USD`, `CC_SPEND_OVERRUN_FRACTION`). The first scan had raised "used $0.05 of $0.04" asks. An Assistant message keeps its own limit with no room.
- **Open finding:** the worker's startup catch-up ran a scan while the daily cap was already exceeded. The catch-up path needs the same cap check as scheduled runs.

## 4. Classifier output cap

The batched classifier failed with "exceeded the 150 output token maximum". Fix: per-verdict tokens 90 to 220 (a live batch packs about 11 items, a backfill batch about 27), and the reply cap is `max(1024, 2 x estimate)` instead of the tight estimate. Size a reply cap from what a verdict really costs, with a floor.

## 5. Daily Review workflow (D-104, D-105, D-106)

- **One item at a time**, with the question, up to six evidence lines, a suggested answer and at most three alternates. Every answer goes through an existing audited route with Undo.
- **Dedupe:** when item-level rows exist, drop the company-level row that summarizes them (and the standing duplicate of a missed-opp row).
- **Value cards:** group the value fields per VDP, but cap a card at about 10 inputs, bin-pack small items together, and label each input by its item on multi-item cards.
- **Order:** today first (activity within 7 days back or 2 ahead), then backfill. Tier by rules over dates, not per-account cases.
- **One count.** Home and the sidebar must derive their counts from the same function as the Review queue, or the surfaces disagree.
- **Prefill exists only for fields with a suggestion rule** (priority, persona, division, title). A target date from the opp's close date is a candidate rule.
- One answer teaches the broadest true rule (series, then account plus attendee domain, then a title word) and moves the other rows that rule would catch in one change set.

## 6. VDP API limits worth upstream requests

No bundle tool; no batch generate; no asset update or delete; `create_use_case` cannot take execution fields; `create_vdp` cannot set owners; discoverable limits are not exposed; no `update_company`; `create_vdp` has no ensure (idempotent) mode.

`set_vdp_owners` **replaces the whole per-role list**, `[]` is valid, and **one unknown, deactivated or non-sales email fails the whole save** with nothing written. So a removal must send the live list minus one, and a staged add must be folded into the same full list (D-106).

## 7. Ops

- The web process **stopped listening after about 4.5 days without exiting**, so launchd `KeepAlive` could not help. Add a port health check that restarts it.
- **Overlapping `npm run build` corrupts `.next/cache/webpack`** (a `WasmHash` TypeError). Run one build at a time.
- More than two heavy agent sessions at once overloaded the Mac (eight crashed it). Run two, niced, and queue the rest.

## 8. Use-case extraction

Person names (a single capitalized word that is no product) and calendar invite subjects were taken as use-case names. Fixed with a name guard (`looksLikeName`), a rule that "<thing> demo / POC / pilot for <Name>" names the thing before it, an invite-subject guard, and a tidy pass over existing candidates (`extract-use-cases@1.0.0`, rules only).
