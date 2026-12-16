# D-108: The agentic Org62 runs read through an in-process `soqlQuery` over the claude.ai connector

- **Status:** Accepted 2026-12-07 (owner asked to finish the D-107 migration). **Built:** server, runner hooks, Health.
- **Date:** 2026-12-07
- **Source:** D-107 left `book`, `missed_opps`, read-in and chat research on `Org62-Sobject-Read`, which now answers `needs-auth`.

## Context
- Those runs are Agent SDK runs with `strictMcpConfig`, the in-process `cc` server and an exact allowlist; their skills, recorders (REC-2), page observer, digest and allowlists all speak `soqlQuery {q}` on the server `Org62-Sobject-Read`.
- Loading the claude.ai connector into them would add about 95 tool schemas to every turn, put Gmail, Slack, Drive and the write-capable `dispatch` next to the model, and need prompt changes.

## Decision
- **A tool-side route.** On the default transport the agent runs load an in-process MCP server with the hosted server's name and one tool, `soqlQuery {q}` (`src/llm/org62-agent-tool.ts`). Its handler is `org62Soql(q)`: the separate one-call run over `dispatch_readonly` of D-107, with its guard (child env allowlist, default-deny PreToolUse hook). The model never touches the connector, and the agent run stays strict-MCP with only its own servers.
- **Nothing else changes for the agent:** tool name, arguments, REST-JSON result, skills, allowlists, recorders. A rejected query returns `[soql_invalid]` with Salesforce's error code and message so the agent can fix it.
- **Cost and auth.** The nested read's cost and tokens are held per server instance and added to the agent run's result (`org62SpendOf`, `addOrg62Spend`). A refused or missing claude.ai sign-in ends a scanner run as an auth failure (the scope pauses).
- **Guard.** Any other tool, including the connector's, fails the agent run as `disallowed_tool` (the runners' existing allowlist). The one-call guard now also denies a tool that is neither `mcp__` nor a known built-in (it reported `no_result`).
- **Health and re-auth.** Re-auth for Org62 is the claude.ai sign-in command (`reauthFor`, the default Health row); the old server's state never reaches Health on this transport.
- **Fallback.** `CC_ORG62_TRANSPORT=mcp` loads the hosted server declared in the Claude config, as before.

## Consequences
- Each query the agent makes costs one nested run (about a fraction of a cent, cache-warm) that the agent's own cost line did not carry before. The agent's mid-run estimate does not see it; the run's final cost does.
- A query takes a nested run's latency (seconds) instead of one MCP round trip; the tool's timeout is raised to match.

## Supersedes
The "agentic scopes follow" consequence of [D-107](0107-org62-claudeai-connector.md). Nothing else.
