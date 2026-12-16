/**
 * D-108: the agentic Org62 paths (scanner `book` and `missed_opps`, read-in, chat research) read Org62 through an
 * in-process `Org62-Sobject-Read` server whose `soqlQuery` is `org62Soql` (the claude.ai connector, D-107). Fakes only
 * (no model, no network, no sign-in): the nested one-call run is a scripted `queryFn`.
 *
 * Pins: the agent run keeps strict MCP with only its own servers (no claude.ai connector loads, so Gmail, Slack, Drive
 * and `dispatch` can never be called from it, and a denied call fails the run as `disallowed_tool`); the tool's result is
 * the REST body the recorders already read; the nested run's cost joins the agent run's; a missing sign-in ends the run
 * as an auth failure; `CC_ORG62_TRANSPORT=mcp` still loads the hosted server; Health stops pointing at the old server.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { reauthFor, classifyError, MCP_SERVER_NAME } from '@/llm/errors';
import { restrictedTools } from '@/llm/mcp-config';
import { SF_BETA_PREFIX, SF_READ_FULL, org62SignInCommand } from '@/llm/org62-claudeai';
import { addOrg62Spend, agentMcpServers, buildOrg62SoqlServer, org62SpendOf } from '@/llm/org62-agent-tool';
import type { HookCallback, Options, SDKMessage } from '@/llm/provider';
import { SdkResearchAgent } from '@/llm/readin/agent';
import { AgentSdkSkillRunner, type QueryFn, type ScanSkillRunInput } from '@/llm/skill-runner';
import { org62Spec } from '@/scanner/runtime/connectors';
import { FakeClock } from '@/scanner/runtime/clock';
import { InMemoryScannerStore } from '@/scanner/store-memory';

import { fakeQuery, type Step } from '../scanner/runtime/helpers/fake-query';
import { PROFILE } from '../scanner/runtime/helpers/world';

const SERVER = MCP_SERVER_NAME.org62!;
const SOQL_TOOL = `mcp__${SERVER}__soqlQuery`;
const envelope = (body: unknown, status = 200) => JSON.stringify({ status_code: status, body, url: 'https://org.example.invalid/x' });
const ROWS = { totalSize: 1, done: true, records: [{ attributes: { type: 'Opportunity' }, Id: '006XX000000OPP1AAA', Name: 'Example Opp' }] };

/** The nested one-call run: calls the hook the way the CLI does, returns the scripted dispatch result, costs 0.002. */
function nested(results: string[], seen: { queries: Array<Record<string, unknown>>; options: Options[] }): QueryFn {
  let n = 0;
  return ({ options }) => {
    seen.options.push(options as Options);
    return (async function* () {
      const pre = (options as Options).hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
      const out = (await pre({ hook_event_name: 'PreToolUse', tool_name: SF_READ_FULL, tool_input: {} } as never, 'u', { signal: new AbortController().signal })) as { hookSpecificOutput?: { updatedInput?: Record<string, unknown> } };
      seen.queries.push(out.hookSpecificOutput?.updatedInput ?? {});
      const id = `u${++n}`;
      yield { type: 'assistant', message: { content: [{ type: 'tool_use', id, name: SF_READ_FULL }] } } as unknown as SDKMessage;
      yield { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: results.shift() ?? envelope(ROWS) }] }] } } as unknown as SDKMessage;
      yield { type: 'result', total_cost_usd: 0.002, modelUsage: {} } as unknown as SDKMessage;
    })();
  };
}

const WINDOW = { from: '2026-11-04T16:00:00.000Z', to: '2026-11-04T18:00:00.000Z' };
const finish: Step[] = [
  { tool: 'mcp__cc__cc_report_coverage', input: { windows: [{ ref: 'soql:org62:book', from: WINDOW.from, to: WINDOW.to }] } },
  { tool: 'mcp__cc__cc_finish', input: { cursor: { value: 'book:2026-11-04', at: WINDOW.to }, complete: true } },
];

async function bookRun(servers: Record<string, unknown>) {
  const store = new InMemoryScannerStore({ clock: new FakeClock('2026-11-04T18:00:00Z'), profile: structuredClone(PROFILE) });
  const { runId } = await store.startRun({ scope: { connector: 'org62', scope: 'book' }, trigger: 'schedule', window: WINDOW });
  const context = await store.getContext({ connector: 'org62', scope: 'book' });
  const input: ScanSkillRunInput = {
    skillPath: 'skills/scan-org62.md',
    model: 'claude-haiku-5-5',
    mcpServers: servers,
    allowedTools: restrictedTools('org62').allowedTools,
    runId,
    context,
    maxTurns: 10,
    costCapUsd: 0.15,
    signal: new AbortController().signal,
    window: WINDOW,
    mode: 'head',
  };
  return { store, input };
}

afterEach(() => {
  delete process.env.CC_ORG62_TRANSPORT;
});

describe('the in-process Org62 server', () => {
  it('is named like the hosted server, so every allowlist, recorder and skill text stays as it was', async () => {
    const s = buildOrg62SoqlServer({ queryFn: nested([], { queries: [], options: [] }) });
    expect(s.name).toBe(SERVER);
    expect(restrictedTools('org62').allowedTools).toEqual([SOQL_TOOL]);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    await s.instance.connect(st);
    const c = new Client({ name: 'fake-cli', version: '1' });
    await c.connect(ct);
    // the one tool the model sees: nothing else of Org62 (and nothing of the connector) is reachable from the agent run
    expect((await c.listTools()).tools.map((t) => t.name)).toEqual(['soqlQuery']);
    await c.close();
  });

  it('the default transport loads it; CC_ORG62_TRANSPORT=mcp loads the hosted server from the Claude config (or fails as before)', () => {
    const def = agentMcpServers('org62', { queryFn: nested([], { queries: [], options: [] }) });
    expect(Object.keys(def)).toEqual([SERVER]);
    expect((def[SERVER] as { type?: string }).type).toBe('sdk');
    process.env.CC_ORG62_TRANSPORT = 'mcp';
    const dir = mkdtempSync(join(tmpdir(), 'cc-org62-agent-'));
    try {
      const cfg = join(dir, 'claude.json');
      writeFileSync(cfg, JSON.stringify({ mcpServers: { [SERVER]: { type: 'http', url: 'https://mcp.example.invalid/org62' } } }));
      expect(agentMcpServers('org62', { configPath: cfg })).toEqual({ [SERVER]: { type: 'http', url: 'https://mcp.example.invalid/org62' } });
      expect(() => agentMcpServers('org62', { configPath: join(dir, 'missing.json') })).toThrow(/config/);
      // Slack is never routed through here
      expect(() => agentMcpServers('slack', { configPath: cfg })).toThrow(/slack/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the scanner spec picks it up on the default transport', () => {
    expect(Object.keys(org62Spec().mcpServers())).toEqual([SERVER]);
  });
});

describe('a book run over the in-process server', () => {
  it('soqlQuery returns the REST body, sends one dispatch_readonly GET, and the nested cost joins the run', async () => {
    const seen = { queries: [] as Array<Record<string, unknown>>, options: [] as Options[] };
    const servers = { [SERVER]: buildOrg62SoqlServer({ queryFn: nested([envelope(ROWS)], seen), configDir: '/cfg' }) };
    const { store, input } = await bookRun(servers);
    const q = 'SELECT Id, Name FROM Opportunity WHERE IsClosed = false LIMIT 50';
    const out = { toolResults: [] as string[], options: undefined as Options | undefined };
    const r = await new AgentSdkSkillRunner({ queryFn: fakeQuery({ steps: [{ tool: SOQL_TOOL, input: { q } }, ...finish] }, out as never) }).run(input, store);
    expect(r.ok).toBe(true);
    // the agent run: strict MCP, only its own servers, nothing of claude.ai
    const o = out.options!;
    expect(o.strictMcpConfig).toBe(true);
    expect(Object.keys(o.mcpServers!).sort()).toEqual(['cc', SERVER].sort());
    expect(o.tools).toEqual([]);
    // the result is the REST body the recorders read, not the connector envelope
    expect(JSON.parse(out.toolResults[0]!)).toMatchObject({ totalSize: 1, records: [{ Id: '006XX000000OPP1AAA' }] });
    // exactly one connector call, a GET of the query resource with the agent's SOQL
    expect(seen.queries).toEqual([{ method: 'GET', url: '/services/data/v66.0/query', queryParams: { q } }]);
    // the nested run is the guarded one-call run (claude.ai config dir, only dispatch_readonly and ToolSearch)
    expect(seen.options[0]!.allowedTools).toEqual([SF_READ_FULL, 'ToolSearch']);
    // cost: the agent run's 0.0031 plus the nested read's 0.002
    expect(r.costUsd).toBeCloseTo(0.0051, 6);
    expect(org62SpendOf(servers)).toMatchObject({ calls: 1, authFailed: false });
  });

  it('a rejected query comes back as an error with its code, so the agent can correct it', async () => {
    const seen = { queries: [] as Array<Record<string, unknown>>, options: [] as Options[] };
    const servers = { [SERVER]: buildOrg62SoqlServer({ queryFn: nested([envelope([{ errorCode: 'INVALID_FIELD', message: "No such column 'Nope' on entity 'Opportunity'" }], 400)], seen), configDir: '/cfg' }) };
    const { store, input } = await bookRun(servers);
    const out = { toolResults: [] as string[] };
    await new AgentSdkSkillRunner({ queryFn: fakeQuery({ steps: [{ tool: SOQL_TOOL, input: { q: 'SELECT Nope FROM Opportunity' } }, ...finish] }, out as never) }).run(input, store);
    expect(out.toolResults[0]).toMatch(/^\[soql_invalid\] .*INVALID_FIELD.*No such column/);
  });

  it('a missing claude.ai sign-in ends the run as an auth failure (the scope pauses; Health shows the claude.ai sign-in)', async () => {
    // no queryFn and a dir that was never signed in: the tool answers needs_auth and starts nothing
    const servers = { [SERVER]: buildOrg62SoqlServer({ configDir: '/nonexistent/claude-org62' }) };
    const { store, input } = await bookRun(servers);
    const r = await new AgentSdkSkillRunner({ queryFn: fakeQuery({ steps: [{ tool: SOQL_TOOL, input: { q: 'SELECT Id FROM Opportunity LIMIT 1' } }, ...finish] }, { toolResults: [] }) }).run(input, store);
    expect(r.ok).toBe(false);
    expect(r.error).toMatchObject({ errorClass: 'auth', message: expect.stringContaining('claude.ai') });
    expect(r.costUsd).toBeCloseTo(0.0031, 6);
  });

  it('the guard: Gmail, Slack, Drive, `dispatch`, the connector itself and every other tool fail the run as disallowed_tool', async () => {
    const names = [
      'mcp__claude_ai_Gmail__send_message',
      'mcp__claude_ai_Slack__slack_send_message',
      'mcp__claude_ai_Google_Drive__create_file',
      `${SF_BETA_PREFIX}dispatch`,
      // even the one read tool of the connector is not for the agent: it reads through `soqlQuery`, not the connector
      SF_READ_FULL,
      `${SF_BETA_PREFIX}display_widget`,
      'ToolSearch',
      'Bash',
      `mcp__${SERVER}__getObjectSchema`,
    ];
    for (const tool of names) {
      const servers = { [SERVER]: buildOrg62SoqlServer({ queryFn: nested([], { queries: [], options: [] }), configDir: '/cfg' }) };
      const { store, input } = await bookRun(servers);
      const out = { toolResults: [] as string[] };
      const r = await new AgentSdkSkillRunner({ queryFn: fakeQuery({ steps: [{ tool, input: {} }, ...finish] }, out as never) }).run(input, store);
      expect(r.ok, tool).toBe(false);
      expect(r.error, tool).toMatchObject({ errorClass: 'config', disallowedTool: tool });
      expect(classifyError(r.error!.message).code, tool).toBe('disallowed_tool');
      expect(out.toolResults, tool).toHaveLength(0);
      expect(org62SpendOf(servers)?.calls, tool).toBe(0);
    }
  });
});

describe('read-in and chat research (SdkResearchAgent)', () => {
  it('a soqlQuery in the run is a nested read: its cost is added to the run, and the run is not tied to any connector', async () => {
    const seen = { queries: [] as Array<Record<string, unknown>>, options: [] as Options[] };
    const servers = { [SERVER]: buildOrg62SoqlServer({ queryFn: nested([envelope(ROWS)], seen), configDir: '/cfg' }) };
    let opts: Options | undefined;
    const queryFn = (({ options }: { options: Options }) => {
      opts = options;
      return (async function* () {
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await (options.mcpServers![SERVER] as unknown as { instance: { connect(t: unknown): Promise<void> } }).instance.connect(st);
        const c = new Client({ name: 'fake-cli', version: '1' });
        await c.connect(ct);
        const r = (await c.callTool({ name: 'soqlQuery', arguments: { q: 'SELECT Id FROM Opportunity LIMIT 1' } })) as { content: Array<{ text: string }> };
        expect(JSON.parse(r.content[0]!.text).totalSize).toBe(1);
        await c.close();
        yield { type: 'result', subtype: 'success', is_error: false, result: 'done', num_turns: 1, total_cost_usd: 0.04, modelUsage: {}, permission_denials: [] } as unknown as SDKMessage;
      })();
    }) as never;
    const res = await new SdkResearchAgent({ queryFn }).run({
      runId: 'r1',
      model: 'claude-sonnet-5-5',
      systemPrompt: ['x'],
      prompt: 'x',
      mcpServers: servers as never,
      externalTools: restrictedTools('org62').allowedTools,
      handlers: {} as never,
      state: {} as never,
      maxTurns: 5,
      costCapUsd: 1,
      signal: new AbortController().signal,
      local: { name: 'local', server: { type: 'sdk', name: 'local', instance: {} } as never, tools: [], done: () => true },
    });
    expect(res.ok).toBe(true);
    expect(res.costUsd).toBeCloseTo(0.042, 6);
    expect(opts!.strictMcpConfig).toBe(true);
    expect(Object.keys(opts!.mcpServers!)).toEqual([SERVER, 'local']);
    expect(seen.queries).toHaveLength(1);
  });
});

describe('cost and Health', () => {
  it('addOrg62Spend adds the nested reads to a result and leaves a run without any untouched', () => {
    const r = { costUsd: 0.01, inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, cacheWriteTokens: 8 };
    expect(addOrg62Spend(r, null)).toBe(r);
    expect(addOrg62Spend(r, { calls: 2, costUsd: 0.004, inputTokens: 1, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, authFailed: false })).toEqual({ costUsd: 0.014, inputTokens: 6, outputTokens: 8, cacheReadTokens: 10, cacheWriteTokens: 12 });
  });

  it('on the default transport an auth failure points at the claude.ai sign-in, never `claude mcp login Org62-Sobject-Read`', () => {
    const c = classifyError('Org62 refused the read (INVALID_SESSION_ID). Sign in again. 401');
    expect(c.errorClass).toBe('auth');
    const re = reauthFor('org62', c)!;
    expect(re.command).toBe(org62SignInCommand());
    expect(JSON.stringify(re)).not.toContain('claude mcp login');
    // Slack keeps its own
    expect(reauthFor('slack', c)!.command).toBe('claude mcp login slack');
    // the fallback transport keeps the old command for both
    process.env.CC_ORG62_TRANSPORT = 'mcp';
    expect(reauthFor('org62', c)!.command).toBe(`claude mcp login ${SERVER}`);
  });
});
