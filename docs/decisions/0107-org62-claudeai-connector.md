# D-107: Org62 is read through the claude.ai connector "Salesforce - Beta"

- **Status:** Accepted 2026-12-07 (owner approved the approach; built for the relay and lookup paths, the agentic scopes follow). **Built:** transport, guard, Health, doctor, manifest, stress harness.
- **Date:** 2026-12-07
- **Source:** owner: read Org62 with his claude.ai account, not through the DevBar gateway and the hosted `Org62-Sobject-Read` server.

## Context
- Org62 reads were one-call Claude runs of `Org62-Sobject-Read` `soqlQuery` ([D-78](0078-slack-org62-reads-via-claude-code-mcp.md) relay), signed in with `claude mcp login` and routed by the DevBar gateway (`apiKeyHelper`).
- The claude.ai connector "Salesforce - Beta" (tools `describe`, `discover`, `dispatch`, `dispatch_readonly`, `display_widget`) loads headless in a Claude Code signed in to claude.ai. Verified 2026-12-07 in a dedicated config dir: one `dispatch_readonly` GET of `/services/data/v66.0/query` returned the Organization id, about $0.002 a read on Haiku.
- `dispatch` can write. The connector sits next to about 30 other claude.ai connectors (Gmail, Slack, Drive...) on the same account.

## Decision
- **One transport, `org62Soql(q)`** (`src/llm/org62-soql.ts`): a one-call run that GETs the query resource through `dispatch_readonly`, unwraps `{status_code, body}`, follows `nextRecordsUrl` (5 pages), and maps HTTP status onto the existing codes (401/403 `http_401`, 400 `soql_invalid`, 429 `rate_limited`, 404 `config`, other `gateway_error`). It returns the REST body, so no parser changes. The relay runtime and `runOneReadLookup` (every lookup job) use it; callers still say `soqlQuery {q}`.
- **A dedicated Claude config dir**, `~/Library/Application Support/command-center/claude-org62` (`CC_ORG62_CLAUDE_DIR`), signed in by the user: `CLAUDE_CONFIG_DIR="<dir>" claude auth login --claudeai`. The app never runs a login. Its Keychain entry is keyed by that dir, so the user's default sign-in and the gateway are untouched.
- **Child env is an allowlist** (`org62ChildEnv`): HOME, USER (the Keychain account: without it the CLI reports signed out), PATH, TMPDIR, LANG, TZ, `NODE_EXTRA_CA_CERTS`, `CLAUDE_CONFIG_DIR`, `ENABLE_CLAUDEAI_MCP_SERVERS=1`. Never `process.env`; no `ANTHROPIC_*`, Bedrock, OAuth token or host-session variable; no `apiKeyHelper`.
- **Guard.** All claude.ai connectors load in that run, so the allowlist is by default-deny: the PreToolUse hook denies every tool but `dispatch_readonly` (and `ToolSearch`, which only loads a schema) and fails the run on any attempt; `dispatch`, `describe`, `discover`, `display_widget` are also in `disallowedTools`. `assertReadOnly` allows `dispatch_readonly` explicitly and refuses `dispatch` whatever the prefix.
- **Fallback.** `CC_ORG62_TRANSPORT=mcp` restores `Org62-Sobject-Read` (and `claude mcp login`) for every path above.
- **Health.** The manifest's re-auth hint is the user's sign-in command for that dir; Health checks the dir has a login, `claude auth status` says logged in, and `claude mcp list` in that dir shows "claude.ai Salesforce - Beta" connected (codes unchanged: `AUTH.ORG62.SIGNED_OUT`, `MCP.SERVER_NOT_DECLARED`).

## Consequences
- Nothing is sent or written: reads only (*tenet: Nothing leaves without approval*; invariants 1 and 2).
- A run's prompt carries about 95 tool schemas (one cache write of ~8K tokens, then cached); a read still costs a fraction of a cent.
- The agentic Org62 scopes (`book`, `missed_opps`) and the chat, read-in and research agents still run the skill with `Org62-Sobject-Read` (they need `strictMcpConfig`, the in-process `cc` server and a skill that calls `dispatch_readonly`). Their recorders already accept `dispatch_readonly`; moving them is a later chunk.
- A claude.ai sign-in is a second sign-in to keep alive (about a month; Health shows when it ends).

## Supersedes
Nothing. Extends [D-65](DECISIONS.md) (windowed scopes) and the relay design (D-78).
