/**
 * Org62 over the claude.ai connector "Salesforce - Beta" (D-107): reads go through `dispatch_readonly` (one REST GET),
 * signed in to the user's claude.ai account in a DEDICATED Claude config dir (`~/Library/Application Support/
 * command-center/claude-org62`), not the DevBar gateway and not `Org62-Sobject-Read`.
 *
 * This file is the pure part: names, the config dir, the allowlisted child env, the SOQL <-> `dispatch_readonly`
 * mapping and the result unwrap. Nothing here spawns a process, reads a credential or writes anywhere.
 *
 * Safety: the connector also exposes `dispatch` (write-capable). Only `dispatch_readonly` is ever allowed; the
 * relay's PreToolUse hook denies every other tool by default (unknown tools too), and `assertReadOnly` refuses
 * `dispatch` by name (src/llm/mcp-config.ts).
 */
import { userInfo } from 'node:os';

import { inStateDir } from '@/lib/state-folder';

/** The server's name in the init event (`mcp_servers[].name`). */
export const SF_BETA_SERVER = 'claude.ai Salesforce - Beta';
/** Tool names are `mcp__claude_ai_<server with non-alphanumerics as _>__<tool>`. */
export const SF_BETA_PREFIX = 'mcp__claude_ai_Salesforce_-_Beta__';
export const SF_READ_TOOL = 'dispatch_readonly';
export const SF_READ_FULL = `${SF_BETA_PREFIX}${SF_READ_TOOL}`;
/** Every tool the connector exposes that this app never calls (denied by name; anything else unknown is denied by default). */
export const SF_BETA_DENIED = ['dispatch', 'describe', 'discover', 'display_widget'] as const;
export const SF_API_VERSION = 'v66.0';
export const SF_QUERY_PATH = `/services/data/${SF_API_VERSION}/query`;

export type Org62Transport = 'claudeai' | 'mcp';

/**
 * `CC_ORG62_TRANSPORT=mcp` falls back to the hosted `Org62-Sobject-Read` server (`claude mcp login`); anything else
 * (the default) is the claude.ai connector.
 */
export function org62Transport(env: Record<string, string | undefined> = process.env): Org62Transport {
  return (env.CC_ORG62_TRANSPORT ?? '').trim().toLowerCase() === 'mcp' ? 'mcp' : 'claudeai';
}

/** The dedicated config dir (CC_ORG62_CLAUDE_DIR overrides; tests and lanes never touch the live one). */
export function org62ClaudeDir(env: Record<string, string | undefined> = process.env): string {
  return env.CC_ORG62_CLAUDE_DIR?.trim() || inStateDir('claude-org62');
}

/** The sign-in command the user runs for that dir (a re-auth hint, never run by the app). */
export function org62SignInCommand(dir: string = org62ClaudeDir()): string {
  return `CLAUDE_CONFIG_DIR="${dir.replace(/(["$`\\])/g, '\\$1')}" claude auth login --claudeai`;
}

const PASS = ['HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ', 'NODE_EXTRA_CA_CERTS', 'PATH'] as const;

/**
 * The child env, built from an allowlist (never `process.env`): nothing of the DevBar gateway, Bedrock, an API key or
 * a host-session token can reach it, so the CLI uses the claude.ai login stored for `configDir`.
 * `NODE_EXTRA_CA_CERTS` (the corporate bundle) comes from the process, else from `extraCa`.
 */
export function org62ChildEnv(configDir: string, source: Record<string, string | undefined> = process.env, o: { extraCa?: string; path?: string } = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASS) {
    const v = source[k];
    if (v) env[k] = v;
  }
  // the CLI looks the login up in the macOS Keychain under the user's name: without USER it finds none (verified:
  // `env -i` without USER reports "not logged in" for a signed-in dir), so a LaunchAgent env gets it from the OS
  if (!env.USER) {
    try {
      env.USER = userInfo().username;
    } catch {
      /* no passwd entry: the CLI then reports signed out */
    }
  }
  if (!env.NODE_EXTRA_CA_CERTS && o.extraCa) env.NODE_EXTRA_CA_CERTS = o.extraCa;
  if (o.path) env.PATH = o.path;
  env.PATH ??= '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
  return { ...env, CLAUDE_CONFIG_DIR: configDir, ENABLE_CLAUDEAI_MCP_SERVERS: '1', CLAUDE_AGENT_SDK_CLIENT_APP: 'command-center-org62/1' };
}

/** A SOQL string -> the `dispatch_readonly` arguments (one GET of the query resource). */
export function soqlDispatchArgs(q: string): { method: 'GET'; url: string; queryParams: { q: string } } {
  return { method: 'GET', url: SF_QUERY_PATH, queryParams: { q } };
}

/** The follow-up page of a long result: the `nextRecordsUrl` path (checked to stay on the query resource). */
export function nextPageArgs(nextRecordsUrl: string): { method: 'GET'; url: string } | null {
  return /^\/services\/data\/v\d+\.\d+\/query\/01g[A-Za-z0-9]+-\d+$/.test(nextRecordsUrl) ? { method: 'GET', url: nextRecordsUrl } : null;
}

export interface DispatchResult {
  status: number | null;
  /** The REST body, parsed (or the raw string when it is not JSON). */
  body: unknown;
}

/** `{status_code, body, url}` (the connector's envelope) -> status and body; null when the text is not the envelope. */
export function parseDispatch(text: string): DispatchResult | null {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const o = j as { status_code?: unknown; body?: unknown };
  if (typeof o.status_code !== 'number' && o.body === undefined) return null;
  return { status: typeof o.status_code === 'number' ? o.status_code : null, body: o.body };
}

export interface SoqlFailure {
  /** A failure code the connector layer already knows (RELAY_FAILURE_CODES + `soql_invalid`). */
  code: 'http_401' | 'soql_invalid' | 'rate_limited' | 'config' | 'gateway_error';
  message: string;
}

/**
 * HTTP status -> the existing failure codes: 401/403 sign-in or access (`http_401`, an auth class), 400 a bad query (`soql_invalid`,
 * MALFORMED_QUERY / INVALID_FIELD / INVALID_TYPE come back as 400), 404 `config`, 429 `rate_limited`, the rest `gateway_error` (transient).
 */
export function failureOfStatus(status: number | null, body: unknown): SoqlFailure | null {
  if (status === null || (status >= 200 && status < 300)) return null;
  const first = Array.isArray(body) ? (body[0] as { errorCode?: unknown; message?: unknown } | undefined) : undefined;
  const detail = typeof first?.errorCode === 'string' ? ` (${first.errorCode})` : '';
  if (status === 401 || status === 403) return { code: 'http_401', message: `Org62 refused the read${detail}. Sign in again.` };
  // a rejected query says why (the field, the token): the agent path hands this to the model so it can correct the query
  const why = typeof first?.message === 'string' ? ` ${first.message.replace(/\s+/g, ' ').slice(0, 240)}` : '';
  if (status === 400) return { code: 'soql_invalid', message: `Org62 rejected the query${detail}.${why}` };
  if (status === 404) return { code: 'config', message: `Org62 has no such resource${detail}.` };
  if (status === 429) return { code: 'rate_limited', message: 'Org62 is rate limiting reads.' };
  return { code: 'gateway_error', message: `Org62 answered ${status}${detail}.` };
}

/**
 * The text every downstream parser expects of a SOQL read: the REST body as JSON (`{totalSize, done, records}`).
 * An error status becomes the Salesforce error array as text (the page observers and `soql_invalid` handling read it).
 */
export function soqlTextOf(text: string): string {
  const d = parseDispatch(text);
  if (!d) return text;
  return typeof d.body === 'string' ? d.body : JSON.stringify(d.body ?? null);
}

/** `nextRecordsUrl` of a result text, when Salesforce holds more rows. */
export function nextRecordsUrlOf(soqlText: string): string | null {
  try {
    const j = JSON.parse(soqlText) as { done?: unknown; nextRecordsUrl?: unknown };
    return j.done === false && typeof j.nextRecordsUrl === 'string' ? j.nextRecordsUrl : null;
  } catch {
    return null;
  }
}

/**
 * The agent-path shim: a tool name + input of either transport -> the SOQL string (`soqlQuery {q}` or
 * `dispatch_readonly {method:'GET', url:…/query, queryParams:{q}}`), or null for any other call.
 */
export function soqlOfToolInput(bareTool: string, input: unknown): string | null {
  const i = (input ?? {}) as { q?: unknown; queryParams?: { q?: unknown } };
  if (bareTool === 'soqlQuery') return typeof i.q === 'string' ? i.q : null;
  if (bareTool === SF_READ_TOOL) return typeof i.queryParams?.q === 'string' ? i.queryParams.q : null;
  return null;
}
