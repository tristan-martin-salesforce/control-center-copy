/**
 * Org62 for the AGENT runs (D-108): the scanners' traversal agent (`book`, `missed_opps`), the read-in agent and the chat
 * research agent. Their skills call `soqlQuery {q}` on the server `Org62-Sobject-Read`. On the default transport that
 * server is an IN-PROCESS one with the same name and the one tool, whose handler is `org62Soql(q)`: a separate one-call
 * run over the claude.ai connector "Salesforce - Beta" (`dispatch_readonly`, D-107).
 *
 * Why this and not the connector inside the agent run:
 *  - the agent run keeps `strictMcpConfig` with only its own servers, so ~95 connector schemas (Gmail, Slack, Drive...,
 *    `dispatch`) never load into its prompt and nothing but `soqlQuery` can reach Org62;
 *  - every tool name, allowlist, recorder (REC-2), page observer, digest and skill text stays as it was;
 *  - the connector call itself runs under the one-call guard (default-deny PreToolUse hook, `disallowed_tool`).
 *
 * The nested run's cost and tokens are not in the agent run's own result: they are kept here per server instance and
 * added to that run's totals by the runner (`org62SpendOf`). `CC_ORG62_TRANSPORT=mcp` restores the hosted server.
 */
import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from '@/llm/provider';
import { z } from 'zod';

import type { ConnectorId } from '../scanner/types';
import { MCP_SERVER_NAME } from './errors';
import { traversalMcpServers } from './mcp-config';
import { org62Transport } from './org62-claudeai';
import { org62Soql } from './org62-soql';
import { loadSkill, type LoadedSkill } from './skill-loader';
import type { QueryFn } from './skill-runner';

/** The lookup skill the nested run uses (its model, turns and cap). */
export const ORG62_TOOL_SKILL = 'skills/read-lookup.md';
export const ORG62_SOQL_TOOL = 'soqlQuery';
/** One agent tool call may run up to five pages of one nested read each (90 s apiece); the SDK's own limit is 30 s. */
export const ORG62_TOOL_TIMEOUT_MS = 420_000;

export interface Org62ToolSpend {
  /** Reads the agent made through this server. */
  calls: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** A read failed because the claude.ai sign-in is missing or refused (the runner ends the run as an auth failure). */
  authFailed: boolean;
}

export interface Org62ToolOptions {
  /** The dedicated Claude config dir (default: the claude-org62 dir). */
  configDir?: string;
  skill?: LoadedSkill;
  queryFn?: QueryFn;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
}

const spends = new WeakMap<object, Org62ToolSpend>();

const emptySpend = (): Org62ToolSpend => ({ calls: 0, costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, authFailed: false });

/** The in-process `Org62-Sobject-Read` server: one tool, `soqlQuery {q}`, answered by `org62Soql`. */
export function buildOrg62SoqlServer(o: Org62ToolOptions = {}): McpSdkServerConfigWithInstance {
  const spend = emptySpend();
  let skill = o.skill;
  const server = createSdkMcpServer({
    name: MCP_SERVER_NAME.org62!,
    version: '1.0.0',
    alwaysLoad: true,
    timeout: ORG62_TOOL_TIMEOUT_MS,
    tools: [
      tool(
        ORG62_SOQL_TOOL,
        'Run one read-only SOQL query against Org62 (Salesforce). Returns the REST result as JSON: {totalSize, done, records, nextRecordsUrl?}. A rejected query returns the error code.',
        { q: z.string().min(1).max(100_000) },
        async (args: { q: string }) => {
          skill ??= loadSkill(ORG62_TOOL_SKILL);
          const r = await org62Soql(args.q, {
            skill,
            ...(o.configDir ? { configDir: o.configDir } : {}),
            ...(o.queryFn ? { queryFn: o.queryFn } : {}),
            ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
            ...(o.env ? { env: o.env } : {}),
          });
          spend.calls += 1;
          spend.costUsd += r.costUsd;
          spend.inputTokens += r.inputTokens;
          spend.outputTokens += r.outputTokens;
          spend.cacheReadTokens += r.cacheReadTokens ?? 0;
          spend.cacheWriteTokens += r.cacheWriteTokens ?? 0;
          if (r.text !== null) return { content: [{ type: 'text' as const, text: r.text }] };
          if (r.code === 'needs_auth' || r.code === 'http_401') spend.authFailed = true;
          // the code and message only (never a body): the agent corrects a rejected query from the error code
          return { content: [{ type: 'text' as const, text: `[${r.code}] ${r.message}` }], isError: true };
        },
      ),
    ],
  });
  spends.set(server, spend);
  return server;
}

/** What the in-process Org62 servers among `servers` spent on nested reads so far (null: none of them is in there). */
export function org62SpendOf(servers: Record<string, unknown> | undefined): Org62ToolSpend | null {
  let total: Org62ToolSpend | null = null;
  for (const v of Object.values(servers ?? {})) {
    const s = v && typeof v === 'object' ? spends.get(v) : undefined;
    if (!s) continue;
    total ??= emptySpend();
    total.calls += s.calls;
    total.costUsd += s.costUsd;
    total.inputTokens += s.inputTokens;
    total.outputTokens += s.outputTokens;
    total.cacheReadTokens += s.cacheReadTokens;
    total.cacheWriteTokens += s.cacheWriteTokens;
    total.authFailed ||= s.authFailed;
  }
  return total;
}

/**
 * The MCP server record an agent run loads for `connector`: the hosted server declared in the user's Claude config
 * (Slack always; Org62 on `CC_ORG62_TRANSPORT=mcp`), or the in-process Org62 server (the default transport).
 * Throws the `config` error of a server that is not declared, as `traversalMcpServers` does.
 */
export function agentMcpServers(connector: ConnectorId, o: Org62ToolOptions & { transport?: 'claudeai' | 'mcp'; configPath?: string } = {}): Record<string, unknown> {
  if (connector === 'org62' && (o.transport ?? org62Transport()) === 'claudeai') return { [MCP_SERVER_NAME.org62!]: buildOrg62SoqlServer(o) };
  return traversalMcpServers(connector, o.configPath);
}

/** Add the nested reads' cost and tokens to a run result (the runner calls this once, when the run ends). */
export function addOrg62Spend<T extends { costUsd: number; inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }>(r: T, s: Org62ToolSpend | null): T {
  if (!s || !s.calls) return r;
  return {
    ...r,
    costUsd: r.costUsd + s.costUsd,
    inputTokens: r.inputTokens + s.inputTokens,
    outputTokens: r.outputTokens + s.outputTokens,
    cacheReadTokens: (r.cacheReadTokens ?? 0) + s.cacheReadTokens,
    cacheWriteTokens: (r.cacheWriteTokens ?? 0) + s.cacheWriteTokens,
  };
}
