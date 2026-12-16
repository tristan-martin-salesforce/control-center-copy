/** Health probes the manifests share. None of them costs a model call. */
import { traversalMcpServers } from '@/llm/mcp-config';
import { org62ClaudeDir, org62SignInCommand } from '@/llm/org62-claudeai';
import { org62DirHasLogin } from '@/llm/org62-soql';
import type { ConnectorHealthProbe, ConnectorId } from '@/scanner/types';

import type { ConnectorRuntime } from './types';

const at = () => new Date().toISOString();

/**
 * A relayed source (Slack, Org62): is its server declared in the Claude config? A real read costs a model turn, so
 * the sign-in itself is judged by the scan runs' init `mcp_servers[].status` (src/llm/errors.ts classifyMcpStatus).
 */
export async function relayDeclaredProbe(connector: ConnectorId, serversFor: (c: ConnectorId) => Record<string, unknown> = traversalMcpServers): Promise<ConnectorHealthProbe> {
  try {
    serversFor(connector);
    return { state: 'ok', detail: 'declared in Claude Code', checkedAt: at() };
  } catch {
    return { state: 'disabled', errorClass: 'config', detail: 'server_not_declared: not set up in Claude Code', checkedAt: at() };
  }
}

/** The runtime's own probe (direct_mcp: one cheap allowlisted read), or ok when it has none. */
export async function runtimeProbe(rt: ConnectorRuntime): Promise<ConnectorHealthProbe> {
  return rt.health ? rt.health() : { state: 'ok', checkedAt: at() };
}

/**
 * Org62 over claude.ai (D-107): is the dedicated config dir signed in? Existence only (no model call, no network); the
 * connector itself is judged by Health ▸ Setup (`claude mcp list` in that dir) and the scan runs' failures.
 */
export async function org62ClaudeAiProbe(dir: string = org62ClaudeDir(), hasLogin: (d: string) => boolean = org62DirHasLogin): Promise<ConnectorHealthProbe> {
  if (hasLogin(dir)) return { state: 'ok', detail: 'signed in to claude.ai (Salesforce - Beta)', checkedAt: at() };
  return { state: 'auth_required', errorClass: 'auth', detail: 'Org62 needs its claude.ai sign-in', reauth: { kind: 'terminal_command', command: org62SignInCommand(dir) }, checkedAt: at() };
}
