/**
 * ONE MCP call with OUR arguments, through a minimal Agent SDK run (the model only relays it): only the given server
 * loads (`strictMcpConfig`, `tools: []`), exactly one tool is allowed, a PreToolUse hook swaps in our arguments and stops
 * anything else, and the output is read from the tool result, never from the model's words. The caller decides which
 * tool may run (src/server/onboarding/identity.ts: the scanners' read allowlist; src/outbox/relay.ts: the Outbox's).
 */
import fs from 'node:fs';

import type { CanUseTool, HookCallback, McpServerConfig, Options, SDKMessage } from '@/llm/provider';
import { agentQuery as sdkQuery } from '@/llm/provider';

import { claudeGatewayConfig, scannerEnv, scannerSettingSources, type GatewayConfig } from '@/llm/claude-env';
import { ledgerHash, type CallMeasurement } from '@/db/ledger';
import { defaultClaudeExecutable, defaultScannerCwd } from '@/llm/env';
import { classifyError, errorText } from '@/llm/errors';
import { estimateCallCostUsd, longPromptThresholdOf, SCANNER_MODEL } from '@/llm/models';
import { org62ChildEnv, SF_BETA_DENIED, SF_BETA_PREFIX } from '@/llm/org62-claudeai';
import { addUsage, RequestMeter, usageFromBlock, usageFromModelUsage, type UsageTotals } from '@/llm/usage';
import type { LoadedSkill } from '@/llm/skill-loader';
import type { QueryFn } from '@/llm/skill-runner';

export interface OneCallResult {
  /** The tool's own output (null when the call did not happen or failed). */
  text: string | null;
  code: string;
  message: string;
  costUsd: number;
  /** Uncached input (D0); cache reads and writes are their own fields. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  model: string;
  started: boolean;
  /**
   * The one tool call was let through to the server (its PreToolUse allowed it). false with no text: the run ended
   * before it called the tool (a timeout while the model was still writing the call), so nothing reached the server.
   * Absent (a fake, an older caller): unknown, treated as "it may have been called".
   */
  called?: boolean;
  /** 0027: requests and their prompt sizes, tools loaded, and the prefix hash (callers book it as `measure`). */
  measure?: CallMeasurement;
}

/** A string argument longer than this reaches the model as a stand-in; the hook swaps the real value in. */
export const STAND_IN_OVER = 200;
export const STAND_IN = '(the app fills this in)';

/**
 * What the model is asked to pass: the same arguments with every long string replaced by a short stand-in. The model
 * only relays the call (the PreToolUse hook and canUseTool swap in `args` as they are), so it never has to re-type a
 * long value: a 74,000-character logging canvas had the model writing ~20,000 tokens of tool input, past the 90 s
 * timeout, on every Apply (2026-11-16). Short values stay as they are, so the call still reads naturally.
 */
export function relayStandIn(args: Record<string, unknown>): Record<string, unknown> {
  const one = (v: unknown): unknown => (typeof v === 'string' ? (v.length > STAND_IN_OVER ? STAND_IN : v) : Array.isArray(v) ? v.map(one) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, one(x)])) : v);
  return one(args) as Record<string, unknown>;
}

export interface OneCallInput {
  servers: Record<string, unknown>;
  /** `mcp__<server>__<tool>`: the only tool the run may call. */
  fullTool: string;
  args: Record<string, unknown>;
  allowedTools: string[];
  disallowedTools: string[];
  /** The relay skill (model, max_turns, budget_usd_per_run, body). */
  skill: LoadedSkill;
  queryFn?: QueryFn;
  gateway?: GatewayConfig;
  timeoutMs?: number;
  /**
   * D-107: run against the user's claude.ai login in a dedicated config dir (the "Salesforce - Beta" connector loads
   * from the account, so there is no `mcpServers` and no strict MCP config). The child env is an allowlist
   * (org62ChildEnv), no gateway env, no apiKeyHelper; the hook still denies every tool but `fullTool`
   * (ToolSearch excepted: it only loads the tool's schema), so another connector's tool can never run.
   */
  claudeAi?: { configDir: string; env?: Record<string, string | undefined> };
}

/** The text of an MCP tool result, whatever wrapper it arrives in (string, content blocks, `{content}`). */
export function toolText(resp: unknown): string {
  if (typeof resp === 'string') return resp;
  if (Array.isArray(resp)) return resp.map(toolText).join('\n');
  if (resp && typeof resp === 'object') {
    const o = resp as { text?: unknown; content?: unknown };
    if (typeof o.text === 'string') return o.text;
    if (o.content !== undefined) return toolText(o.content);
    return JSON.stringify(resp);
  }
  return '';
}

export async function runOneToolCall(c: OneCallInput): Promise<OneCallResult> {
  const skill = c.skill;
  const model = typeof skill.frontmatter.model === 'string' ? skill.frontmatter.model : SCANNER_MODEL;
  const maxTurns = Math.max(typeof skill.frontmatter.max_turns === 'number' ? skill.frontmatter.max_turns : 2, c.claudeAi ? 5 : 0);
  const cap = typeof skill.frontmatter.budget_usd_per_run === 'number' ? skill.frontmatter.budget_usd_per_run : 0.03;
  const base: OneCallResult = { text: null, code: '', message: '', costUsd: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, model, started: false, called: false };
  const full = c.fullTool;
  /**
   * Any tool but the one call (and, in claude.ai mode, ToolSearch): deny by default, so a name that is neither an `mcp__`
   * tool nor a known built-in (a slip, a new CLI tool) fails the run as `disallowed_tool` too, not as `no_result`.
   */
  const isOther = (name: string) => name !== full && !(c.claudeAi && name === 'ToolSearch');
  const ac = new AbortController();
  let failure: { code: string; message: string } | null = null;
  const fail = (code: string, message: string) => {
    failure ??= { code, message };
    if (!ac.signal.aborted) ac.abort();
  };
  let captured: string | null = null;
  let called = false;
  const preToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PreToolUse') return {};
    if (input.tool_name === full && captured === null) {
      called = true;
      return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: c.args } };
    }
    // claude.ai mode: the model finds the deferred connector tool with ToolSearch (schema only, no data)
    if (c.claudeAi && input.tool_name === 'ToolSearch') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } };
    const deny = { hookEventName: 'PreToolUse' as const, permissionDecision: 'deny' as const, permissionDecisionReason: 'only the one lookup is allowed' };
    if (isOther(input.tool_name)) {
      fail('disallowed_tool', 'The lookup tried another tool and was stopped.');
      return { continue: false, stopReason: 'disallowed tool', hookSpecificOutput: deny };
    }
    return { continue: false, stopReason: 'one call only', hookSpecificOutput: deny };
  };
  const postToolUse: HookCallback = async (input) => {
    if (input.hook_event_name !== 'PostToolUse' || input.tool_name !== full) return {};
    captured ??= toolText(input.tool_response);
    return { continue: false, stopReason: 'lookup captured' };
  };
  const canUseTool: CanUseTool = async (name) => {
    if (c.claudeAi && name === 'ToolSearch') return { behavior: 'allow' };
    if (name !== full) return { behavior: 'deny', message: 'only the one lookup is allowed', interrupt: true };
    called = true;
    return { behavior: 'allow', updatedInput: c.args };
  };
  const gateway = c.claudeAi ? { env: {} } : (c.gateway ?? (c.queryFn ? { env: {} } : claudeGatewayConfig()));
  const claudeAiEnv = c.claudeAi ? org62ChildEnv(c.claudeAi.configDir, c.claudeAi.env ?? process.env, { extraCa: c.queryFn ? undefined : claudeGatewayConfig().env.NODE_EXTRA_CA_CERTS }) : null;
  const cwd = defaultScannerCwd();
  if (!c.queryFn) fs.mkdirSync(cwd, { recursive: true });
  const options: Options = {
    model,
    effort: 'low',
    tools: c.claudeAi ? ['ToolSearch'] : [],
    mcpServers: c.claudeAi ? {} : (c.servers as Record<string, McpServerConfig>),
    strictMcpConfig: !c.claudeAi,
    allowedTools: c.claudeAi ? [full, 'ToolSearch'] : c.allowedTools,
    disallowedTools: c.claudeAi ? SF_BETA_DENIED.map((t) => `${SF_BETA_PREFIX}${t}`) : c.disallowedTools,
    permissionMode: 'dontAsk',
    canUseTool,
    hooks: { PreToolUse: [{ hooks: [preToolUse] }], PostToolUse: [{ hooks: [postToolUse] }] },
    // COST-8: no settings files; the gateway env and apiKeyHelper are passed below.
    settingSources: scannerSettingSources(),
    skills: [],
    persistSession: false,
    maxTurns,
    maxBudgetUsd: cap,
    systemPrompt: skill.body,
    env: claudeAiEnv ?? scannerEnv(gateway.env),
    ...(gateway.apiKeyHelper ? { settings: { apiKeyHelper: gateway.apiKeyHelper } } : {}),
    cwd,
    pathToClaudeCodeExecutable: defaultClaudeExecutable(),
    abortController: ac,
  };
  const standIn = relayStandIn(c.args);
  const filled = JSON.stringify(standIn) !== JSON.stringify(c.args) ? ` Pass "${STAND_IN}" exactly as written: the app fills in those values.` : '';
  const prompt = `## Run\nCall \`${full}\` exactly once with these arguments:\n\`\`\`json\n${JSON.stringify(standIn)}\n\`\`\`\n${filled ? `${filled.trim()}\n` : ''}${c.claudeAi ? `If \`${full}\` is not in your tool list yet, load it first with ToolSearch (query \`select:${full}\`).\n` : ''}Then reply DONE.`;
  const watchdog = setTimeout(() => fail('timeout', 'The lookup took too long.'), c.timeoutMs ?? 90_000);
  const usage = new Map<string, number>();
  const meter = new RequestMeter(longPromptThresholdOf);
  let toolCount: number | undefined;
  const fullUseIds = new Set<string>(); // the tool_use ids of the one call (claude.ai mode matches its result by id)
  const blocks = new Map<string, UsageTotals>(); // D0: the tokens behind each estimate (a lookup that dies before its result)
  let result = { ...base, started: true };
  let resultCost: number | null = null;
  const q = (c.queryFn ?? (sdkQuery as unknown as QueryFn))({ prompt, options });
  try {
    for await (const msg of q as AsyncIterable<SDKMessage>) {
      if (msg.type === 'system' && msg.subtype === 'init') {
        toolCount = (msg.tools ?? []).length;
      } else if (msg.type === 'assistant') {
        const m = msg.message as unknown as { id?: string; model?: string; content?: Array<{ type: string; name?: string; id?: string }>; usage?: Record<string, number | null> };
        for (const b of m.content ?? []) {
          if (b.type === 'tool_use' && b.name === full && b.id) fullUseIds.add(b.id);
          if (b.type === 'tool_use' && b.name && isOther(b.name)) fail('disallowed_tool', 'The lookup tried another tool and was stopped.');
        }
        if (m.usage) {
          const key = m.id ?? `m${usage.size}`;
          usage.set(key, estimateCallCostUsd(m.model ?? model, m.usage));
          blocks.set(key, usageFromBlock(m.model ?? model, m.usage));
          meter.observe(key, m.model ?? model, m.usage);
          if ([...usage.values()].reduce((a, c) => a + c, 0) > cap) fail('cost_cap', 'The lookup hit its cost cap.');
        }
      } else if (msg.type === 'user' && captured === null) {
        const content = (msg.message as { content?: unknown }).content;
        // claude.ai mode: ToolSearch's own result (a tool reference) is never the lookup; only the result of `full` is
        if (Array.isArray(content)) for (const b of content as Array<{ type?: string; content?: unknown; tool_use_id?: string }>) if (b.type === 'tool_result' && (!c.claudeAi || (b.tool_use_id && fullUseIds.has(b.tool_use_id)))) captured ??= toolText(b.content);
      } else if (msg.type === 'result') {
        resultCost = msg.total_cost_usd ?? null;
        // D0: cache reads and writes are booked apart from uncached input.
        const u = usageFromModelUsage(msg.modelUsage as Record<string, unknown> | undefined);
        result = { ...result, inputTokens: u?.inputTokens ?? 0, outputTokens: u?.outputTokens ?? 0, cacheReadTokens: u?.cacheReadTokens ?? 0, cacheWriteTokens: u?.cacheWriteTokens ?? 0 };
        for (const d of msg.permission_denials ?? []) if (isOther(d.tool_name)) fail('disallowed_tool', 'The lookup tried another tool and was stopped.');
      }
    }
  } catch (e) {
    if (!failure && captured === null) {
      const c = classifyError(`${errorText(e)}`);
      failure = { code: c.code, message: c.errorClass === 'auth' ? 'Sign in again, then Detect again.' : 'The lookup did not finish.' };
    }
  } finally {
    clearTimeout(watchdog);
    try {
      (q as { close?: () => void }).close?.();
    } catch {
      /* closed */
    }
  }
  const costUsd = resultCost ?? [...usage.values()].reduce((a, c) => a + c, 0);
  if (resultCost === null && blocks.size) {
    const u = addUsage(...blocks.values());
    result = { ...result, inputTokens: u.inputTokens, outputTokens: u.outputTokens, cacheReadTokens: u.cacheReadTokens, cacheWriteTokens: u.cacheWriteTokens };
  }
  // 0027: the relay's prefix is its skill plus the one tool; its requests are what the meter saw.
  result = { ...result, measure: { ...meter.measure(), ...(toolCount != null ? { toolCount } : {}), prefixHash: ledgerHash(model, full, skill.body) } };
  const f = failure as { code: string; message: string } | null;
  if (f?.code === 'disallowed_tool') return { ...result, called, costUsd, text: null, code: f.code, message: f.message };
  if (captured !== null) return { ...result, called: true, costUsd, text: captured, code: 'ok', message: '' };
  return { ...result, called, costUsd, text: null, code: f?.code ?? 'no_result', message: f?.message ?? 'The lookup did not return anything.' };
}
