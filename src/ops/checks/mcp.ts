/**
 * Slack and Org62 in Claude Code (`claude mcp list`, names and states only): declared and signed in. A server that
 * is not declared needs `claude mcp add` first, not a login (CONN-8: MCP.SERVER_NOT_DECLARED); a signed-out one is
 * AUTH.SLACK.SIGNED_OUT / AUTH.ORG62.SIGNED_OUT. Per-server states and codes are in `data` for Health ▸ Setup.
 */
import { org62ChildEnv, org62ClaudeDir, org62SignInCommand, org62Transport, SF_BETA_SERVER } from '../../llm/org62-claudeai';
import { org62DirHasLogin } from '../../llm/org62-soql';
import { findServer, listMcp, ORG62_SERVER, SLACK_SERVER, type McpServerStatus } from '../mcp';
import type { DependencyState } from '../../reauth/types';
import { bad, ok, type Check, type CheckResult, type CheckStatus } from './types';

export const checkMcp: Check = async (c) => {
  const { ok: listed, servers, missing } = await listMcp(c.exec, c.claudeBin);
  if (missing) return bad('skip', 'mcp', 'MCP servers (Slack, Org62)', 'Claude Code is not installed (see the claude CLI line)', undefined, { servers: { [SLACK_SERVER]: 'missing', [ORG62_SERVER]: 'missing' } }, { code: 'DEP.CLAUDE.MISSING', state: 'missing' });
  if (!listed) return bad('skip', 'mcp', 'MCP servers (Slack, Org62)', 'could not run "claude mcp list"', 'check the claude CLI', undefined, { state: 'unknown' });
  // D-107: Org62 is the claude.ai connector "Salesforce - Beta" in its own config dir (a separate claude.ai sign-in), not the
  // hosted Org62-Sobject-Read server; `CC_ORG62_TRANSPORT=mcp` keeps the old check
  if (org62Transport() === 'claudeai') {
    const dir = org62ClaudeDir();
    const signedIn = org62DirHasLogin(dir);
    const r = signedIn ? await listMcp(c.exec, c.claudeBin, org62ChildEnv(dir, process.env) as NodeJS.ProcessEnv) : { ok: true, servers: [] as McpServerStatus[] };
    return summarizeMcp(servers, { servers: r.ok ? r.servers : [], name: SF_BETA_SERVER, login: org62SignInCommand(dir), signedIn, listed: r.ok });
  }
  return summarizeMcp(servers);
};

/** Org62 over claude.ai: where its connector is read from (the dedicated config dir's `claude mcp list`). */
export interface Org62ClaudeAiSource {
  servers: McpServerStatus[];
  name: string;
  login: string;
  /** The dir holds a claude.ai sign-in (its `.claude.json` exists). */
  signedIn: boolean;
  /** `claude mcp list` ran in that dir. */
  listed: boolean;
}

export interface McpServerSetup {
  state: DependencyState;
  code?: string;
}

export function summarizeMcp(servers: McpServerStatus[], org62?: Org62ClaudeAiSource): CheckResult {
  const want = [
    { name: SLACK_SERVER, label: 'Slack', login: `claude mcp login ${SLACK_SERVER}`, signedOut: 'AUTH.SLACK.SIGNED_OUT' },
    { name: org62?.name ?? ORG62_SERVER, label: 'Org62', login: org62?.login ?? `claude mcp login ${ORG62_SERVER}`, signedOut: 'AUTH.ORG62.SIGNED_OUT' },
  ];
  const parts: string[] = [];
  const fixes: string[] = [];
  const setup: Record<string, McpServerSetup> = {};
  let worst: CheckStatus = 'ok';
  let code: string | undefined;
  for (const w of want) {
    const isOrg62 = Boolean(org62) && w.label === 'Org62';
    const s = findServer(isOrg62 ? org62!.servers : servers, w.name);
    if (isOrg62 && !org62!.signedIn) {
      parts.push('Org62: not signed in to claude.ai');
      fixes.push(w.login);
      if (worst !== 'fail') worst = 'warn';
      setup[ORG62_SERVER] = { state: 'signed_out', code: w.signedOut };
      code ??= w.signedOut;
    } else if (isOrg62 && !s) {
      parts.push(org62!.listed ? 'Org62: the "Salesforce - Beta" connector is not on this claude.ai account' : 'Org62: could not list connectors');
      fixes.push(org62!.listed ? 'enable the "Salesforce - Beta" connector in claude.ai (Settings ▸ Connectors)' : 'check the claude CLI');
      if (worst !== 'fail') worst = org62!.listed ? 'fail' : 'warn';
      setup[ORG62_SERVER] = org62!.listed ? { state: 'missing', code: 'MCP.SERVER_NOT_DECLARED' } : { state: 'unknown' };
      if (org62!.listed) code ??= 'MCP.SERVER_NOT_DECLARED';
    } else if (!s) {
      parts.push(`${w.label}: not configured`);
      fixes.push(`add the ${w.name} MCP server in Claude Code (claude mcp add --transport http ${w.name} <server URL>), then ${w.login}`);
      worst = 'fail';
      setup[isOrg62 ? ORG62_SERVER : w.name] = { state: 'missing', code: 'MCP.SERVER_NOT_DECLARED' };
      code ??= 'MCP.SERVER_NOT_DECLARED';
    } else if (s.state === 'connected') {
      parts.push(`${w.label}: connected`);
      setup[isOrg62 ? ORG62_SERVER : w.name] = { state: 'ok' };
    } else if (s.state === 'needs_auth') {
      parts.push(`${w.label}: needs auth`);
      fixes.push(w.login);
      if (worst !== 'fail') worst = 'warn';
      setup[isOrg62 ? ORG62_SERVER : w.name] = { state: 'signed_out', code: w.signedOut };
      code ??= w.signedOut;
    } else {
      parts.push(`${w.label}: ${s.state}`);
      fixes.push(`${w.label}: check network, then retry`);
      if (worst !== 'fail') worst = 'warn';
      setup[isOrg62 ? ORG62_SERVER : w.name] = { state: s.state === 'failed' ? 'offline' : 'unknown', ...(s.state === 'failed' ? { code: 'NET.SERVICE_DOWN' } : {}) };
      if (s.state === 'failed') code ??= 'NET.SERVICE_DOWN';
    }
  }
  const stateOf = (w: (typeof want)[number]) => findServer(org62 && w.label === 'Org62' ? (org62.signedIn ? org62.servers : []) : servers, w.name)?.state ?? 'missing';
  const data = { servers: Object.fromEntries(want.map((w) => [org62 && w.label === 'Org62' ? ORG62_SERVER : w.name, stateOf(w)])), setup };
  return worst === 'ok'
    ? ok('mcp', 'MCP servers (Slack, Org62)', parts.join(', '), data)
    : bad(worst, 'mcp', 'MCP servers (Slack, Org62)', parts.join(', '), fixes.join('; '), data, { code });
}
