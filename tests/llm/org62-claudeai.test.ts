/**
 * D-107: Org62 over the claude.ai connector "Salesforce - Beta" (`dispatch_readonly`), with fakes only (no model, no
 * network, no sign-in). Covers the pure mapping, the allowlisted child env, the read-only guard (`dispatch` refused),
 * the one-call run's hook (every other tool denied, ToolSearch only to load the schema), status-code mapping,
 * `nextRecordsUrl` paging, the relay and `runOneReadLookup` routing, and the Health/doctor/manifest wiring.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { claudeRelayRuntime } from '@/connectors/runtime';
import { org62Manifest } from '@/connectors/org62/manifest';
import { org62ClaudeAiProbe } from '@/connectors/runtime/probes';
import { assertReadOnly } from '@/llm/mcp-config';
import {
  failureOfStatus,
  nextPageArgs,
  nextRecordsUrlOf,
  org62ChildEnv,
  org62ClaudeDir,
  org62SignInCommand,
  org62Transport,
  parseDispatch,
  SF_BETA_PREFIX,
  SF_READ_FULL,
  soqlDispatchArgs,
  soqlOfToolInput,
  soqlTextOf,
} from '@/llm/org62-claudeai';
import { Org62PageObserver } from '@/llm/org62-pages';
import { org62Soql } from '@/llm/org62-soql';
import { loadSkill } from '@/llm/skill-loader';
import type { HookCallback, Options, SDKMessage } from '@/llm/provider';
import type { QueryFn } from '@/llm/skill-runner';
import type { ExecFn } from '@/ops/exec';
import { summarizeMcp } from '@/ops/checks/mcp';
import { org62Handler } from '@/reauth/handlers';
import { runOneReadLookup } from '@/server/onboarding/identity';

const skill = loadSkill('skills/read-lookup.md');
const ORG = { attributes: { type: 'Organization' }, Id: '00D000000000062EAA' };
const envelope = (body: unknown, status = 200) => JSON.stringify({ status_code: status, body, url: 'https://org.example.invalid/x' });

/** A fake run: records its options, calls the hook the way the SDK would, returns the tool results in order. */
function fakeRun(results: string[], seen: { options?: Options; calls: Array<Record<string, unknown>>; hooks: string[] }): QueryFn {
  return ({ options }) => {
    seen.options = options as Options;
    return (async function* () {
      yield { type: 'system', subtype: 'init', tools: ['x'] } as unknown as SDKMessage;
      const pre = (options as Options).hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
      for (const text of results) {
        const out = (await pre({ hook_event_name: 'PreToolUse', tool_name: SF_READ_FULL, tool_input: {} } as never, 'u', { signal: new AbortController().signal })) as { hookSpecificOutput?: { updatedInput?: Record<string, unknown> } };
        seen.calls.push(out.hookSpecificOutput?.updatedInput ?? {});
        // the model first loads the deferred tool with ToolSearch (its result must never be taken for the lookup)
        yield { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'ts1', name: 'ToolSearch' }] } } as unknown as SDKMessage;
        yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'ts1', content: [{ type: 'text', text: '{"type":"tool_reference","tool_name":"x"}' }] }] } } as unknown as SDKMessage;
        yield { type: 'assistant', message: { content: [{ type: 'tool_use', id: `u${seen.calls.length}`, name: SF_READ_FULL }] } } as unknown as SDKMessage;
        yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `u${seen.calls.length}`, content: [{ type: 'text', text }] }] } } as unknown as SDKMessage;
        // a second call in the same run is stopped by the hook
        const again = (await pre({ hook_event_name: 'PreToolUse', tool_name: SF_READ_FULL, tool_input: {} } as never, 'u', { signal: new AbortController().signal })) as { hookSpecificOutput?: { permissionDecision?: string } };
        seen.hooks.push(again.hookSpecificOutput?.permissionDecision ?? '');
      }
      yield { type: 'result', total_cost_usd: 0.002, modelUsage: {} } as unknown as SDKMessage;
    })();
  };
}

const fresh = () => ({ calls: [] as Array<Record<string, unknown>>, hooks: [] as string[] }) as { options?: Options; calls: Array<Record<string, unknown>>; hooks: string[] };

describe('names, config dir, sign-in command', () => {
  it('the tool name is the claude.ai server name with non-alphanumerics as underscores', () => {
    expect(SF_READ_FULL).toBe('mcp__claude_ai_Salesforce_-_Beta__dispatch_readonly');
    expect(SF_READ_FULL.startsWith(SF_BETA_PREFIX)).toBe(true);
  });
  it('transport: claude.ai by default, Org62-Sobject-Read only when CC_ORG62_TRANSPORT=mcp', () => {
    expect(org62Transport({})).toBe('claudeai');
    expect(org62Transport({ CC_ORG62_TRANSPORT: 'MCP' })).toBe('mcp');
    expect(org62Transport({ CC_ORG62_TRANSPORT: 'nonsense' })).toBe('claudeai');
  });
  it('the dir is CC_ORG62_CLAUDE_DIR or the state folder; the sign-in command targets that dir, claude.ai only', () => {
    expect(org62ClaudeDir({ CC_ORG62_CLAUDE_DIR: '/x/y z' })).toBe('/x/y z');
    expect(org62ClaudeDir({})).toMatch(/command-center\/claude-org62$/);
    expect(org62SignInCommand('/x/y z')).toBe('CLAUDE_CONFIG_DIR="/x/y z" claude auth login --claudeai');
    expect(org62SignInCommand('/x/$(rm -rf)')).toContain('\\$(rm');
  });
});

describe('child env is an allowlist', () => {
  const source = {
    HOME: '/h', USER: 'u', PATH: '/bin', TMPDIR: '/t', NODE_EXTRA_CA_CERTS: '/ca.pem', LANG: 'en_US.UTF-8',
    ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'https://gw', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_OAUTH_TOKEN: 'o', CLAUDE_CODE_MESSAGING_TOKEN: 'm', SECRET: 's',
  };
  it('carries only the basics, the CA bundle and the config dir; no gateway, key or host-session variable', () => {
    const env = org62ChildEnv('/cfg', source);
    expect(Object.keys(env).sort()).toEqual(['CLAUDE_AGENT_SDK_CLIENT_APP', 'CLAUDE_CONFIG_DIR', 'ENABLE_CLAUDEAI_MCP_SERVERS', 'HOME', 'LANG', 'NODE_EXTRA_CA_CERTS', 'PATH', 'TMPDIR', 'USER']);
    expect(env.CLAUDE_CONFIG_DIR).toBe('/cfg');
    expect(JSON.stringify(env)).not.toMatch(/ANTHROPIC|BEDROCK|OAUTH|MESSAGING|SECRET/);
  });
  it('USER (the Keychain account) is always present; the CA bundle falls back to the given path', () => {
    const env = org62ChildEnv('/cfg', { HOME: '/h' }, { extraCa: '/gw/ca.pem' });
    expect(env.USER).toBeTruthy();
    expect(env.NODE_EXTRA_CA_CERTS).toBe('/gw/ca.pem');
  });
});

describe('SOQL <-> dispatch_readonly mapping', () => {
  it('a SOQL string is one GET of the query resource', () => {
    expect(soqlDispatchArgs('SELECT Id FROM Organization')).toEqual({ method: 'GET', url: '/services/data/v66.0/query', queryParams: { q: 'SELECT Id FROM Organization' } });
  });
  it('the envelope unwraps to the REST body; a non-envelope text passes through', () => {
    expect(JSON.parse(soqlTextOf(envelope({ totalSize: 1, done: true, records: [ORG] })))).toMatchObject({ records: [{ Id: ORG.Id }] });
    expect(soqlTextOf('plain text')).toBe('plain text');
    expect(parseDispatch('{"records":[]}')).toBeNull();
  });
  it('nextRecordsUrl is followed only on the query resource', () => {
    const t = JSON.stringify({ done: false, nextRecordsUrl: '/services/data/v66.0/query/01gABC123-2000', records: [] });
    expect(nextRecordsUrlOf(t)).toBe('/services/data/v66.0/query/01gABC123-2000');
    expect(nextPageArgs('/services/data/v66.0/query/01gABC123-2000')).toEqual({ method: 'GET', url: '/services/data/v66.0/query/01gABC123-2000' });
    expect(nextPageArgs('/services/data/v66.0/sobjects/Account/001')).toBeNull();
    expect(nextRecordsUrlOf(JSON.stringify({ done: true, records: [] }))).toBeNull();
  });
  it('HTTP statuses map onto the existing failure codes', () => {
    expect(failureOfStatus(200, {})).toBeNull();
    expect(failureOfStatus(401, [])?.code).toBe('http_401');
    expect(failureOfStatus(403, [])?.code).toBe('http_401');
    expect(failureOfStatus(400, [{ errorCode: 'MALFORMED_QUERY', message: 'x' }])).toMatchObject({ code: 'soql_invalid' });
    expect(failureOfStatus(429, null)?.code).toBe('rate_limited');
    expect(failureOfStatus(404, null)?.code).toBe('config');
    expect(failureOfStatus(503, null)?.code).toBe('gateway_error');
  });
  it('the agent-path shim reads the SOQL from either tool and the observers accept both', () => {
    expect(soqlOfToolInput('soqlQuery', { q: 'SELECT 1' })).toBe('SELECT 1');
    expect(soqlOfToolInput('dispatch_readonly', soqlDispatchArgs('SELECT 2'))).toBe('SELECT 2');
    expect(soqlOfToolInput('dispatch', soqlDispatchArgs('SELECT 3'))).toBeNull();
    const o = new Org62PageObserver();
    o.onToolResult('mcp__claude_ai_Salesforce_-_Beta__dispatch_readonly', soqlDispatchArgs('SELECT Id FROM Opportunity LIMIT 50'), envelope({ totalSize: 1, done: true, records: [ORG] }));
    expect(o.queries).toBe(1);
    expect(o.readWhole()).toBe(true);
    o.onToolResult('mcp__claude_ai_Salesforce_-_Beta__dispatch', soqlDispatchArgs('SELECT 1'), '{}');
    expect(o.queries).toBe(1);
  });
});

describe('the read-only guard', () => {
  it('allows dispatch_readonly and proves `dispatch` is refused, with and without the connector prefix', () => {
    expect(() => assertReadOnly([SF_READ_FULL])).not.toThrow();
    expect(() => assertReadOnly(['dispatch_readonly'])).not.toThrow();
    expect(() => assertReadOnly([`${SF_BETA_PREFIX}dispatch`])).toThrow(/refusing/);
    expect(() => assertReadOnly(['dispatch'])).toThrow(/refusing/);
    expect(() => assertReadOnly(['mcp__other__dispatch'])).toThrow(/refusing/);
  });
});

describe('org62Soql (one call over dispatch_readonly)', () => {
  it('sends the GET, unwraps the body, books the cost; allows only that tool and ToolSearch', async () => {
    const seen = fresh();
    const r = await org62Soql('SELECT Id FROM Organization', { skill, configDir: '/cfg', queryFn: fakeRun([envelope({ totalSize: 1, done: true, records: [ORG] })], seen) });
    expect(r.code).toBe('ok');
    expect(JSON.parse(r.text!).records[0].Id).toBe('00D000000000062EAA');
    expect(seen.calls[0]).toEqual(soqlDispatchArgs('SELECT Id FROM Organization'));
    expect(seen.hooks).toEqual(['deny']);
    const o = seen.options!;
    expect(o.allowedTools).toEqual([SF_READ_FULL, 'ToolSearch']);
    expect(o.disallowedTools).toEqual(expect.arrayContaining([`${SF_BETA_PREFIX}dispatch`, `${SF_BETA_PREFIX}describe`, `${SF_BETA_PREFIX}discover`]));
    expect(o.disallowedTools).not.toContain(SF_READ_FULL);
    expect(o.strictMcpConfig).toBe(false);
    expect(o.mcpServers).toEqual({});
    expect((o.env as Record<string, string>).CLAUDE_CONFIG_DIR).toBe('/cfg');
    expect(JSON.stringify(o.env)).not.toMatch(/ANTHROPIC|BEDROCK/);
    expect(o.settings).toBeUndefined();
    expect(r.costUsd).toBeCloseTo(0.002);
  });

  it('every other tool is denied by the hook and fails the run (dispatch, Gmail, unknown); ToolSearch is let through', async () => {
    for (const name of [`${SF_BETA_PREFIX}dispatch`, 'mcp__claude_ai_Gmail__send_message', 'mcp__brand_new__tool', 'Bash', 'BrandNewBuiltin']) {
      const q: QueryFn = ({ options }) =>
        (async function* () {
          const pre = (options as Options).hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
          const out = (await pre({ hook_event_name: 'PreToolUse', tool_name: name, tool_input: {} } as never, 'u', { signal: new AbortController().signal })) as { hookSpecificOutput?: { permissionDecision?: string } };
          expect(out.hookSpecificOutput?.permissionDecision).toBe('deny');
          yield { type: 'assistant', message: { content: [{ type: 'tool_use', name }] } } as unknown as SDKMessage;
        })();
      const r = await org62Soql('SELECT 1', { skill, configDir: '/cfg', queryFn: q });
      expect(r, name).toMatchObject({ text: null, code: 'disallowed_tool' });
    }
    const q: QueryFn = ({ options }) =>
      (async function* () {
        const pre = (options as Options).hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
        const out = (await pre({ hook_event_name: 'PreToolUse', tool_name: 'ToolSearch', tool_input: {} } as never, 'u', { signal: new AbortController().signal })) as { hookSpecificOutput?: { permissionDecision?: string } };
        expect(out.hookSpecificOutput?.permissionDecision).toBe('allow');
        yield { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'ts', name: 'ToolSearch' }] } } as unknown as SDKMessage;
        yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'ts', content: [{ type: 'text', text: '{"type":"tool_reference"}' }] }] } } as unknown as SDKMessage;
        yield { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'rd', name: SF_READ_FULL }] } } as unknown as SDKMessage;
        yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'rd', content: [{ type: 'text', text: envelope({ totalSize: 0, done: true, records: [] }) }] }] } } as unknown as SDKMessage;
      })();
    const ok = await org62Soql('SELECT 1', { skill, configDir: '/cfg', queryFn: q });
    expect(ok.code).toBe('ok');
    expect(JSON.parse(ok.text!)).toMatchObject({ records: [] });
    // a run that only loads the tool (ToolSearch's result) never returns that as the lookup
    const only: QueryFn = () =>
      (async function* () {
        yield { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'ts', name: 'ToolSearch' }] } } as unknown as SDKMessage;
        yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'ts', content: [{ type: 'text', text: 'No matching deferred tools found' }] }] } } as unknown as SDKMessage;
      })();
    expect(await org62Soql('SELECT 1', { skill, configDir: '/cfg', queryFn: only })).toMatchObject({ text: null, code: 'no_result' });
  });

  it('maps an error status onto a failure code and returns no text', async () => {
    const bad = await org62Soql('SELECT Nope FROM Organization', { skill, configDir: '/cfg', queryFn: fakeRun([envelope([{ errorCode: 'INVALID_FIELD', message: 'x' }], 400)], fresh()) });
    expect(bad).toMatchObject({ text: null, code: 'soql_invalid' });
    const auth = await org62Soql('SELECT 1', { skill, configDir: '/cfg', queryFn: fakeRun([envelope([{ errorCode: 'INVALID_SESSION_ID' }], 401)], fresh()) });
    expect(auth).toMatchObject({ text: null, code: 'http_401' });
  });

  it('follows nextRecordsUrl and merges the pages (cost and tokens add up)', async () => {
    const seen = fresh();
    const p1 = envelope({ totalSize: 3, done: false, nextRecordsUrl: '/services/data/v66.0/query/01gABC123-2', records: [{ Id: 'a' }, { Id: 'b' }] });
    const p2 = envelope({ totalSize: 3, done: true, records: [{ Id: 'c' }] });
    let n = 0;
    const q: QueryFn = (input) => fakeRun([n++ === 0 ? p1 : p2], seen)(input);
    const r = await org62Soql('SELECT Id FROM Account', { skill, configDir: '/cfg', queryFn: q });
    const j = JSON.parse(r.text!) as { records: Array<{ Id: string }>; totalSize: number };
    expect(j.records.map((x) => x.Id)).toEqual(['a', 'b', 'c']);
    expect(j.totalSize).toBe(3);
    expect(seen.calls[1]).toEqual({ method: 'GET', url: '/services/data/v66.0/query/01gABC123-2' });
    expect(r.costUsd).toBeCloseTo(0.004);
  });

  it('a config dir that was never signed in is needs_auth, with nothing started (no fake given)', async () => {
    const r = await org62Soql('SELECT 1', { skill, configDir: '/nonexistent/claude-org62' });
    expect(r).toMatchObject({ text: null, code: 'needs_auth', started: false, costUsd: 0 });
  });
});

describe('routing', () => {
  it('the relay reads Org62 over claude.ai by default and over the hosted server when asked', async () => {
    const seen = fresh();
    const rt = claudeRelayRuntime({ connector: 'org62', readTools: ['soqlQuery'], queryFn: fakeRun([envelope({ totalSize: 1, done: true, records: [ORG] })], seen), org62ConfigDir: '/cfg', org62Transport: 'claudeai' });
    const r = await rt.call('soqlQuery', { q: 'SELECT Id FROM Organization' });
    expect(r.json).toMatchObject({ records: [{ Id: ORG.Id }] });
    expect(seen.options!.strictMcpConfig).toBe(false);
    const legacy = fresh();
    const q: QueryFn = ({ options }) => {
      legacy.options = options as Options;
      return (async function* () {
        const pre = (options as Options).hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
        await pre({ hook_event_name: 'PreToolUse', tool_name: 'mcp__Org62-Sobject-Read__soqlQuery', tool_input: {} } as never, 'u', { signal: new AbortController().signal });
        yield { type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: '{"records":[]}' }] }] } } as unknown as SDKMessage;
      })();
    };
    const old = claudeRelayRuntime({ connector: 'org62', readTools: ['soqlQuery'], queryFn: q, mcpServersFor: () => ({ 'Org62-Sobject-Read': { type: 'http', url: 'https://x.invalid' } }), org62Transport: 'mcp' });
    await old.call('soqlQuery', { q: 'SELECT Id FROM User' });
    expect(legacy.options!.strictMcpConfig).toBe(true);
    expect(Object.keys(legacy.options!.mcpServers ?? {})).toEqual(['Org62-Sobject-Read']);
  });

  it('the relay still refuses a tool off the manifest allowlist, and dispatch is not on it', async () => {
    const rt = claudeRelayRuntime({ connector: 'org62', readTools: org62Manifest.readTools, queryFn: fakeRun([], fresh()), org62ConfigDir: '/cfg' });
    await expect(rt.call('dispatch', soqlDispatchArgs('SELECT 1'))).rejects.toMatchObject({ name: expect.stringMatching(/Refused|Error/) });
    expect(org62Manifest.readTools).toEqual(['soqlQuery']);
  });

  it('runOneReadLookup (every lookup job) takes the same path for org62 soqlQuery', async () => {
    const seen = fresh();
    const r = await runOneReadLookup({ connector: 'org62', tool: 'soqlQuery', args: { q: 'SELECT Id FROM Organization' } }, { queryFn: fakeRun([envelope({ totalSize: 1, done: true, records: [ORG] })], seen), org62Transport: 'claudeai', org62ConfigDir: '/cfg' });
    expect(r.code).toBe('ok');
    expect(JSON.parse(r.text!).records[0].Id).toBe(ORG.Id);
    expect(seen.calls[0]).toEqual(soqlDispatchArgs('SELECT Id FROM Organization'));
  });
});

describe('manifest, probe and Health/doctor', () => {
  it('the re-auth hint is the user\'s own sign-in command for the dedicated dir (claude.ai, never run by the app)', () => {
    expect(org62Manifest.auth.reauthHint.hint).toContain('claude auth login --claudeai');
    expect(org62Manifest.auth.reauthHint.hint).toContain('claude-org62');
    expect(org62Manifest.server).toBe('Org62-Sobject-Read');
  });
  it('the probe is ok with a login in the dir and asks for the sign-in without one', async () => {
    expect((await org62ClaudeAiProbe('/d', () => true)).state).toBe('ok');
    const p = await org62ClaudeAiProbe('/d', () => false);
    expect(p).toMatchObject({ state: 'auth_required', errorClass: 'auth' });
    expect(p.reauth?.command).toContain('claude auth login --claudeai');
  });
  const connected = [{ name: 'claude.ai Salesforce - Beta', state: 'connected' as const }];
  const slack = [{ name: 'slack', state: 'connected' as const }];
  const src = (o: Partial<Parameters<typeof summarizeMcp>[1] & object> = {}) => ({ servers: connected, name: 'claude.ai Salesforce - Beta', login: 'CLAUDE_CONFIG_DIR="/d" claude auth login --claudeai', signedIn: true, listed: true, ...o });
  it('doctor: connected, not signed in, connector missing, listing failed', () => {
    expect(summarizeMcp(slack, src()).status).toBe('ok');
    const out = summarizeMcp(slack, src({ signedIn: false, servers: [] }));
    expect(out).toMatchObject({ status: 'warn', code: 'AUTH.ORG62.SIGNED_OUT' });
    expect(JSON.stringify(out)).toContain('claude auth login --claudeai');
    const miss = summarizeMcp(slack, src({ servers: [] }));
    expect(miss).toMatchObject({ status: 'fail', code: 'MCP.SERVER_NOT_DECLARED' });
    expect(JSON.stringify(miss)).toContain('Salesforce - Beta');
    expect(summarizeMcp(slack, src({ servers: [], listed: false })).status).toBe('warn');
    // setup rows stay keyed by the dependency's server id
    expect((summarizeMcp(slack, src()).data as { setup: Record<string, { state: string }> }).setup['Org62-Sobject-Read']).toEqual({ state: 'ok' });
    // D-108: nothing on the default transport reads the old server, so its needs-auth state (default config dir) is not Health's Org62 state
    const stale = [{ name: 'Org62-Sobject-Read', state: 'needs_auth' as const }, ...slack];
    const h = summarizeMcp(stale, src());
    expect(h.status).toBe('ok');
    expect(JSON.stringify(h)).not.toMatch(/needs auth|claude mcp login Org62/);
    expect((h.data as { setup: Record<string, { state: string }> }).setup['Org62-Sobject-Read']).toEqual({ state: 'ok' });
  });
});

describe('Health re-auth handler (claude.ai transport)', () => {
  const mk = (loggedIn: boolean, list: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-org62-'));
    writeFileSync(join(dir, '.claude.json'), '{}');
    const exec = vi.fn<ExecFn>(async (_c, args) => ({ code: 0, stdout: args[0] === 'auth' ? JSON.stringify({ loggedIn }) : list, stderr: '', timedOut: false }));
    const openTerminal = vi.fn(async () => ({ ok: true }));
    return { dir, exec, openTerminal, deps: { exec, claudeBin: 'claude', openTerminal } as never };
  };
  const withDir = async <T,>(dir: string, f: () => Promise<T>): Promise<T> => {
    vi.stubEnv('CC_ORG62_CLAUDE_DIR', dir);
    try {
      return await f();
    } finally {
      vi.unstubAllEnvs();
    }
  };

  it('signed in and the connector connected: ok; the status runs with the dedicated dir and an allowlisted env, never a login', async () => {
    const t = mk(true, 'claude.ai Salesforce - Beta: https://x/y (HTTP) - ✔ Connected');
    const st = await withDir(t.dir, () => org62Handler(t.deps).status());
    expect(st).toMatchObject({ state: 'ok', setupState: 'ok' });
    for (const [, args, o] of t.exec.mock.calls) {
      expect(args[0]).not.toBe('login');
      expect((o as { env: Record<string, string> }).env.CLAUDE_CONFIG_DIR).toBe(t.dir);
      expect(Object.keys((o as { env: Record<string, string> }).env).join()).not.toMatch(/ANTHROPIC|BEDROCK/);
    }
    rmSync(t.dir, { recursive: true });
  });

  it('logged out: expired; connector absent: missing with the fix; no login file: signed_out with the command', async () => {
    const a = mk(false, '');
    expect(await withDir(a.dir, () => org62Handler(a.deps).status())).toMatchObject({ state: 'auth_needed', setupState: 'expired' });
    const b = mk(true, 'slack: https://x (HTTP) - ✔ Connected');
    expect(await withDir(b.dir, () => org62Handler(b.deps).status())).toMatchObject({ setupState: 'missing', code: 'MCP.SERVER_NOT_DECLARED' });
    const empty = mkdtempSync(join(tmpdir(), 'cc-org62-'));
    const h = await withDir(empty, async () => org62Handler(mk(true, '').deps));
    expect(await withDir(empty, () => h.status())).toMatchObject({ setupState: 'signed_out', code: 'AUTH.ORG62.SIGNED_OUT' });
    expect(h.describe()?.command).toContain('claude auth login --claudeai');
    for (const d of [a.dir, b.dir, empty]) rmSync(d, { recursive: true });
  });

  it('act opens Terminal with the sign-in command only when confirmed', async () => {
    const t = mk(true, '');
    const h = await withDir(t.dir, async () => org62Handler(t.deps));
    expect((await h.act({ confirm: false })).status).toBe('needs_confirm');
    expect(t.openTerminal).not.toHaveBeenCalled();
    const r = await h.act({ confirm: true });
    expect(r.status).toBe('launched');
    expect(t.openTerminal).toHaveBeenCalledWith(expect.stringContaining('claude auth login --claudeai'));
    rmSync(t.dir, { recursive: true });
  });
});
