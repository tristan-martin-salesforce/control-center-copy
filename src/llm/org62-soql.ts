/**
 * `org62Soql(q)`: ONE SOQL read over the claude.ai connector (D-107). The transport under every Org62 lookup
 * (the relay runtime, `runOneReadLookup`): a one-call Claude run that GETs the query resource through
 * `dispatch_readonly`, unwraps `{status_code, body}`, follows `nextRecordsUrl`, and maps the HTTP status onto the
 * failure codes the callers already handle. The text it returns is the REST body (`{totalSize, done, records}`), the
 * same shape `soqlQuery` returned, so no parser changes.
 */
import fs from 'node:fs';
import path from 'node:path';

import { runOneToolCall, type OneCallResult } from '@/llm/one-call';
import { failureOfStatus, nextPageArgs, nextRecordsUrlOf, org62ClaudeDir, parseDispatch, SF_READ_FULL, soqlDispatchArgs, soqlTextOf } from '@/llm/org62-claudeai';
import type { LoadedSkill } from '@/llm/skill-loader';
import type { QueryFn } from '@/llm/skill-runner';

export interface Org62SoqlOptions {
  skill: LoadedSkill;
  /** The dedicated Claude config dir (default: org62ClaudeDir()). */
  configDir?: string;
  queryFn?: QueryFn;
  timeoutMs?: number;
  /** Pages (calls) to read when Salesforce holds more rows behind `nextRecordsUrl`. Default 5. */
  maxPages?: number;
  env?: Record<string, string | undefined>;
}

const add = (a: OneCallResult, b: OneCallResult): OneCallResult => ({
  ...b,
  costUsd: a.costUsd + b.costUsd,
  inputTokens: a.inputTokens + b.inputTokens,
  outputTokens: a.outputTokens + b.outputTokens,
  cacheReadTokens: (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0),
  cacheWriteTokens: (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0),
});

const one = (args: Record<string, unknown>, o: Org62SoqlOptions): Promise<OneCallResult> =>
  runOneToolCall({
    servers: {},
    fullTool: SF_READ_FULL,
    args,
    allowedTools: [SF_READ_FULL],
    disallowedTools: [],
    skill: o.skill,
    claudeAi: { configDir: o.configDir ?? org62ClaudeDir(), ...(o.env ? { env: o.env } : {}) },
    ...(o.queryFn ? { queryFn: o.queryFn } : {}),
    ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
  });

/** The dir has been signed in (its `.claude.json` exists: existence only, nothing is read). */
export const org62DirHasLogin = (dir: string): boolean => fs.existsSync(path.join(dir, '.claude.json'));

/** Read one SOQL statement. `text` is the REST body as JSON; a failed read has `text: null` and a mapped `code`. */
export async function org62Soql(q: string, o: Org62SoqlOptions): Promise<OneCallResult> {
  if (!o.queryFn && !org62DirHasLogin(o.configDir ?? org62ClaudeDir())) {
    return { text: null, code: 'needs_auth', message: 'Sign in to claude.ai for Org62 (Settings ▸ Sources ▸ Org62).', costUsd: 0, inputTokens: 0, outputTokens: 0, model: '', started: false, called: false };
  }
  let acc = await one(soqlDispatchArgs(q), o);
  if (acc.text === null) return acc;
  let d = parseDispatch(acc.text);
  const fail = failureOfStatus(d?.status ?? null, d?.body);
  if (fail) return { ...acc, text: null, code: fail.code, message: fail.message };
  let text = soqlTextOf(acc.text);
  const maxPages = o.maxPages ?? 5;
  for (let page = 1; page < maxPages; page++) {
    const next = nextRecordsUrlOf(text);
    const args = next ? nextPageArgs(next) : null;
    if (!args) break;
    const r = await one(args, o);
    acc = add(acc, r);
    if (r.text === null) return { ...acc, text: null, code: r.code, message: r.message };
    d = parseDispatch(r.text);
    const f = failureOfStatus(d?.status ?? null, d?.body);
    if (f) return { ...acc, text: null, code: f.code, message: f.message };
    const more = JSON.parse(soqlTextOf(r.text)) as { records?: unknown[]; done?: boolean; nextRecordsUrl?: string };
    const base = JSON.parse(text) as { records?: unknown[] };
    text = JSON.stringify({ ...more, totalSize: (base.records?.length ?? 0) + (more.records?.length ?? 0), records: [...(base.records ?? []), ...(more.records ?? [])] });
  }
  return { ...acc, text, code: 'ok', message: '' };
}
