/**
 * The Daily Review's VDP lane (D-106): the standing `vdp_change` row is one line per VDP ("3 items open") and is not
 * answerable in place. A review asks the item-level questions instead, one row each, answered through the routes the
 * Changes tab already uses:
 *
 *   vdp_identity  a company identity that needs you: confirm the best guess, take an alternate (`setVdpIdentity`, a
 *                 local mapping with Undo), or Search… in the dialog
 *   vdp_value     the items of ONE VDP that need a value (use-case inputs, an AE no forecast names, the entitlement), one
 *                 card with every field as an input, each prefilled from the app's suggestion: accept stages one item per
 *                 item with the suggestion and what you typed (`draftVdpUpdate`, which shows in Staged)
 *   vdp_wrong     a value in VDP that looks wrong, with the app's fix (`draftVdpUpdate`)
 *   vdp_ae        the AE the Specialist Forecast names that the VDP does not list: add them (`draftVdpUpdate`)
 *   vdp_new_company  a company VDP lacks ("Acme is not in VDP"): ONE card per company however many Org62 accounts map to
 *                 it (`newco:<name>`); accept stages the one `create_company`
 *   vdp_asset     an asset candidate: confirm or dismiss (`setVdpCandidate`), or, once confirmed, stage the add
 *
 * All ride kind `vdp_change` (no new NeedKind; source ids `identity:`, `value:`, `wrong:`, `ae:`, `asset:`) and tell
 * themselves apart by `reviewKind`. Only a scoped review raises them, so the standing queue, the sidebar count and Home
 * do not move. Accepting NEVER pushes: it stages an Outbox item (or saves a mapping); the push stays the user's click on
 * Activity ▸ VDP (*tenet: Nothing leaves without approval*). Items the app applies by itself (autopilot's known values)
 * and handoffs (only you, in VDP) are not questions, so they get no row here; their VDP keeps its standing row.
 * Removing an AE is never raised: it is only ever the user's own click (`removeVdpAe`).
 * Today first, backfill behind: a value, a fix or an AE of a VDP whose opp or account had activity in the last week
 * (vdp-recency.ts) is tier 2; the rest is tier 3 (backfill), as assets always are. A VDP with any item question loses
 * its one-line company row (`covered`).
 * Pure over the context the server read.
 */
import type { NeedChoice, NeedEvidence, NeedInput, NeedRow, NeedVerb, ReviewTier, VdpAssetCandidate, VdpAssetItem, VdpCompanyIdentity, VdpCoverageRow, VdpIdentityPick, VdpStep } from '@/contract';
import { batchKeyOf, clip, evidenceOf } from '../review';
import { callVerb, isSnoozed, laterVerb, needRow, sinceOf, verb } from '../row';
import type { NeedsContext } from '../types';
import { KIND_URGENCY } from '../urgency';
import { vdpRecency } from './vdp-recency';
import { groupNewCompanies, type NewCompanyGroup } from './vdp';

const HREF = '/activity?view=vdp';

/** Seconds each question takes. */
export const ESTIMATE_SEC_VDP = { identity: 20, value: 30, wrong: 20, ae: 15, asset: 15 } as const;

const show = (v: unknown): string => (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) ? '(empty)' : Array.isArray(v) ? v.join(', ') : String(v));
const text = (v: unknown): string | null => (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length) ? null : Array.isArray(v) ? v.join(', ') : String(v));
const fiscal = (y: number | null, q: number | null) => (y !== null && y !== undefined ? `FY${String(y).padStart(2, '0').slice(-2)}${q ? ` Q${q}` : ''}` : null);
const vdpName = (v: Pick<VdpCoverageRow, 'companyName' | 'fiscalYear' | 'fiscalQuarter'>) => [v.companyName, fiscal(v.fiscalYear, v.fiscalQuarter)].filter(Boolean).join(' ');
const accountOf = (v: Pick<VdpCoverageRow, 'accountId' | 'companyName'>) => (v.accountId ? { id: v.accountId, label: v.companyName, href: `/deals/${v.accountId}` } : null);
const sourceOf = (v: Pick<VdpCoverageRow, 'url'>) => (v.url ? { label: 'Open in VDP', url: v.url } : null);
const joinWords = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// ---- company identity --------------------------------------------------------------------------------------------------

const pickKey = (p: VdpIdentityPick) => (p.kind === 'match' ? `match:${p.id}` : `create:${p.name.toLowerCase()}`);
const pickLabel = (p: VdpIdentityPick) => (p.kind === 'match' ? p.name : `Create “${p.name}”`);

function identityRow(id: VdpCompanyIdentity, ctx: NeedsContext): NeedRow {
  const sourceId = `identity:${id.key}`;
  const company = id.accounts[0]?.name ?? id.pick.name;
  const accountIds = id.accounts.map((a) => a.id);
  const first = id.accounts[0] ?? null;
  // the dialog's options: the current pick, then the alternatives (matches and companies to create), each once
  const seen = new Set([pickKey(id.pick)]);
  const alts = id.alternatives.filter((a) => !seen.has(pickKey(a.pick)) && !!seen.add(pickKey(a.pick))).slice(0, 3);
  const choices: NeedChoice[] = alts.map((a, i) => ({ id: `alt:${i + 1}`, label: pickLabel(a.pick), detail: a.why, verb: 'accept', input: { pick: a.pick } }));
  const sure = id.confidence >= 0.9 ? 'sure' : id.confidence >= 0.6 ? 'likely' : 'unsure';
  return needRow({
    kind: 'vdp_change',
    sourceId,
    reviewKind: 'vdp_identity',
    title: `Which VDP company is ${company}?`,
    why: id.reason,
    account: first ? { id: first.id, label: first.name, href: `/deals/${first.id}` } : null,
    verbs: [
      callVerb({ id: 'accept', label: id.pick.kind === 'match' ? `It is ${id.pick.name}` : `Create “${id.pick.name}”`, kbd: 'a', primary: true, route: 'setVdpIdentity', body: { key: id.key, accountIds, pick: id.pick }, undoable: true, feature: 'vdp' }),
      verb({ id: 'edit', label: 'Search…', kbd: 'e', href: HREF, feature: 'vdp' }),
      laterVerb('vdp_change', sourceId, `VDP company: ${company}`, ctx, 'vdp'),
    ],
    groupKey: 'admin',
    urgency: KIND_URGENCY.vdp_change,
    since: sinceOf([], ctx.nowMs),
    estimateMin: 1,
    confidence: id.confidence >= 0.6 ? 'likely' : 'guess',
    subject: `vdp:${id.key}`,
    question: `Which VDP company is ${company}?`,
    evidence: evidenceOf([
      { label: 'Why this one', detail: clip(id.reason), kind: 'other' },
      id.accounts.length ? { label: id.accounts.length === 1 ? 'Org62 account' : 'Org62 accounts', detail: clip(id.accounts.map((a) => (a.chain.length > 1 ? `${a.name} (${a.chain.slice(1).join(' › ')})` : a.name)).join(' · ')), kind: 'org62' } : null,
      ...alts.slice(0, 2).map((a): NeedEvidence => ({ label: `Or ${pickLabel(a.pick)}`, detail: clip(a.why), kind: 'other' })),
      id.hiddenVdps ? { label: 'VDPs you are not on', detail: `VDP holds ${id.hiddenVdps} more for this company`, kind: 'other' } : null,
    ]),
    suggestion: { label: pickLabel(id.pick), why: `${id.reason} · saved as your mapping; nothing is created in VDP until you push`, confidence: sure },
    choices,
    batchKey: batchKeyOf('vdp_change', id.key, null, 'identity'),
    batchWhy: null,
    estimateSec: ESTIMATE_SEC_VDP.identity,
    reviewTier: 2,
    reviewScope: 'vdp',
  });
}

// ---- items: a value, a fix, the AE -----------------------------------------------------------------------------------

type StepKind = 'vdp_value' | 'vdp_wrong' | 'vdp_ae';

/** The inputs an item lets you fill in (the Apply's non-fixed fields), with the app's suggestion for each. */
function inputsOf(s: VdpStep): NeedInput[] {
  return (s.apply?.fields ?? [])
    .filter((f) => !f.fixed)
    .map((f) => ({ field: f.field, label: f.label, required: f.required, multiline: f.multiline, options: f.options, suggested: text(s.suggestion?.values[f.field] ?? f.suggested) }));
}

const reviewKindOf = (s: VdpStep): StepKind => (s.kind === 'ae' && s.check === 'wrong' ? 'vdp_ae' : s.check === 'wrong' ? 'vdp_wrong' : 'vdp_value');
const PREFIX: Record<StepKind, string> = { vdp_value: 'value', vdp_wrong: 'wrong', vdp_ae: 'ae' };

/** A step is a question for the user when the app can stage it, VDP's MCP takes it, it is still to do, and autopilot would not apply it. */
const askable = (s: VdpStep): boolean => s.who === 'app' && !!s.apply && !s.disabled && s.state === 'todo' && s.policy !== 'auto';

function stepRow(v: VdpCoverageRow, s: VdpStep, ctx: NeedsContext, tier: ReviewTier): NeedRow {
  const apply = s.apply!;
  const kind = reviewKindOf(s);
  const sourceId = `${PREFIX[kind]}:${apply.key}`;
  const inputs = inputsOf(s);
  const values: Record<string, string> = {};
  for (const i of inputs) if (i.suggested !== null) values[i.field] = i.suggested;
  const missing = inputs.filter((i) => i.required && i.suggested === null);
  const name = vdpName(v);
  const gap = s.gaps[0] ?? null;
  const fields = apply.fields.filter((f) => !f.fixed || kind !== 'vdp_value');
  const change = fields
    .map((f) => ({ f, to: text(s.suggestion?.values[f.field] ?? f.suggested) }))
    .filter((x) => x.to !== null)
    .map((x) => (x.f.current !== null && x.f.current !== undefined ? `${x.f.label}: ${show(x.f.current)} → ${x.to}` : `${x.f.label} = ${x.to}`))
    .join(' · ');
  const question =
    kind === 'vdp_ae'
      ? `${s.title}? The Specialist Forecast names someone the ${name} VDP does not list.`
      : kind === 'vdp_wrong'
        ? `Fix this on the ${name} VDP: ${s.title}?`
        : missing.length
          ? `What goes in ${joinWords(missing.map((m) => m.label))} for ${s.title} (${v.companyName})?`
          : `${s.title} on the ${name} VDP: use these values?`;
  const hasSuggestion = Object.keys(values).length > 0 || (kind !== 'vdp_value' && !!change);
  const suggestion = hasSuggestion
    ? {
        label: s.suggestion?.line || change || apply.label,
        why: [s.suggestion?.basis.join('; ') || null, kind === 'vdp_value' ? s.detail : (gap?.why ?? s.detail), missing.length ? `Still needed: ${missing.map((m) => m.label).join(', ')}` : null, 'It is staged for your push; nothing goes to VDP yet'].filter(Boolean).join(' · '),
        confidence: missing.length ? ('unsure' as const) : ('likely' as const),
      }
    : null;
  // one required enum left to fill and a handful of values: offer them as the alternates
  const only = missing.length === 1 && missing[0]!.options.length && missing[0]!.options.length <= 3 ? missing[0]! : null;
  const choices: NeedChoice[] = only ? only.options.map((o, i) => ({ id: `opt:${i + 1}`, label: o, verb: 'accept', input: { values: { ...values, [only.field]: o } } })) : [];
  const verbs: NeedVerb[] = [
    callVerb({ id: 'accept', label: missing.length ? 'Stage with my value' : kind === 'vdp_ae' ? 'Stage: add them' : 'Stage it', kbd: 'a', primary: true, route: 'draftVdpUpdate', body: { itemKey: apply.key, ...(Object.keys(values).length ? { values } : {}) }, feature: 'vdp' }),
    laterVerb('vdp_change', sourceId, `VDP: ${s.title}`.slice(0, 120), ctx, 'vdp'),
  ];
  // rows that make the same change (one field, one value) are answered alike, across VDPs; the account otherwise
  const sameChange = kind !== 'vdp_ae' && !missing.length && Object.keys(values).length === 1;
  return needRow({
    kind: 'vdp_change',
    sourceId,
    reviewKind: kind,
    title: `${s.title} · ${v.companyName}`,
    why: [gap?.why ?? s.detail, apply.label].filter(Boolean).join(' · ') || s.title,
    account: accountOf(v),
    opp: v.opportunityId ? { id: v.opportunityId, label: v.opportunityName ?? v.companyName, href: null } : null,
    verbs,
    groupKey: 'admin',
    urgency: KIND_URGENCY.vdp_change,
    since: sinceOf([v.lastActivityAt], ctx.nowMs),
    source: sourceOf(v),
    estimateMin: 1,
    confidence: missing.length ? 'guess' : 'likely',
    subject: `vdp:${v.vdpSlug}`,
    question,
    evidence: evidenceOf([
      gap?.why ? { label: 'What looks wrong', detail: clip(gap.why), kind: 'other' } : null,
      s.detail && s.detail !== gap?.why ? { label: 'Why', detail: clip(s.detail), kind: 'other' } : null,
      ...fields.filter((f) => f.current !== null && f.current !== undefined && show(f.current) !== '(empty)').slice(0, 2).map((f): NeedEvidence => ({ label: `In VDP now: ${f.label}`, detail: clip(show(f.current)), kind: 'other' })),
      { label: 'The VDP', detail: [name, v.status.label].join(' · '), url: v.url ?? null, kind: 'other' },
    ]),
    suggestion,
    choices,
    inputs,
    batchKey: sameChange ? batchKeyOf('vdp_change', null, 'change', `${Object.keys(values)[0]}=${Object.values(values)[0]}`) : batchKeyOf('vdp_change', v.accountId, null, kind),
    batchWhy: null,
    estimateSec: kind === 'vdp_ae' ? ESTIMATE_SEC_VDP.ae : kind === 'vdp_wrong' ? ESTIMATE_SEC_VDP.wrong : missing.length ? ESTIMATE_SEC_VDP.value + 15 : ESTIMATE_SEC_VDP.value,
    reviewTier: tier,
    reviewScope: 'vdp',
  });
}

// ---- values, grouped per VDP --------------------------------------------------------------------------------------------

/** A card holds at most this many fields (readable at a glance); the contract's own cap is 32. */
export const MAX_INPUTS = 10;

/** The item part of an Apply key (`<slug>:use_case:3` → `use_case:3`): stable, so a card keeps its id. */
const itemKeyOf = (v: Pick<VdpCoverageRow, 'vdpSlug'>, s: VdpStep): string => {
  const k = s.apply!.key;
  return k.startsWith(`${v.vdpSlug}:`) ? k.slice(v.vdpSlug.length + 1) : k;
};

/**
 * The plain name of an item: its title without the field list the title appends ("Use case: Execution phase, Target
 * date" → "Use case"), so a question can name the fields once. Only a use case's fill-in title carries one; any other
 * title is already a name ("Entitlement leveraged is not set").
 */
export function itemNameOf(s: VdpStep): string {
  const i = s.title.lastIndexOf(': ');
  return s.kind === 'use_case_fields' && i > 0 ? s.title.slice(0, i) : s.title;
}

/** FNV-1a over the keys: a short, stable suffix for a card that holds several items. */
const hashOf = (keys: readonly string[]): string => {
  let h = 0x811c9dc5;
  for (const c of keys.join('\n')) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  return h.toString(36);
};

/**
 * One VDP's value items as cards. A VDP whose fields fit one card (at most 10) is one card (`value:<slug>`, every item
 * on it). A bigger one is packed: items are bin-packed into cards of at most 10 fields, an item's fields always together
 * (first fit, biggest first, ties by item key, so the same items always land in the same cards). A card of one item is
 * `value:<slug>:<item>`; a card of several is `value:<slug>:set:<hash of its sorted item keys>`. An item with more fields
 * than a card holds is split on its own (`…:2`, titled "(1 of 2)").
 */
function valueRows(v: VdpCoverageRow, steps: readonly VdpStep[], ctx: NeedsContext, tier: ReviewTier): NeedRow[] {
  const total = steps.reduce((n, s) => n + inputsOf(s).length, 0);
  if (total <= MAX_INPUTS) return [valueRow(v, steps, { sourceId: `value:${v.vdpSlug}`, slice: null, part: null }, ctx, tier)];
  const items = steps.map((s) => ({ s, key: itemKeyOf(v, s), n: inputsOf(s).length })).sort((a, b) => a.key.localeCompare(b.key));
  const out: NeedRow[] = [];
  for (const { s, key, n } of items.filter((x) => x.n > MAX_INPUTS)) {
    const of = Math.ceil(n / MAX_INPUTS);
    for (let i = 0; i < of; i++) out.push(valueRow(v, [s], { sourceId: i ? `value:${v.vdpSlug}:${key}:${i + 1}` : `value:${v.vdpSlug}:${key}`, slice: [i * MAX_INPUTS, (i + 1) * MAX_INPUTS], part: { i: i + 1, of } }, ctx, tier));
  }
  const bins: Array<{ used: number; items: typeof items }> = [];
  for (const it of items.filter((x) => x.n <= MAX_INPUTS).sort((a, b) => b.n - a.n || a.key.localeCompare(b.key))) {
    const bin = bins.find((b) => b.used + it.n <= MAX_INPUTS);
    if (bin) {
      bin.used += it.n;
      bin.items.push(it);
    } else bins.push({ used: it.n, items: [it] });
  }
  for (const b of bins.map((x) => x.items.sort((p, q) => p.key.localeCompare(q.key))).sort((p, q) => p[0]!.key.localeCompare(q[0]!.key))) {
    const sourceId = b.length === 1 ? `value:${v.vdpSlug}:${b[0]!.key}` : `value:${v.vdpSlug}:set:${hashOf(b.map((x) => x.key))}`;
    out.push(valueRow(v, b.map((x) => x.s), { sourceId, slice: null, part: null }, ctx, tier));
  }
  return out;
}

interface ValueCard {
  sourceId: string;
  /** The part of a long item's fields this card holds, when the item is split. */
  slice: [number, number] | null;
  part: { i: number; of: number } | null;
}

/**
 * One card for the items of a VDP that need a value. Every field is an input (`item`: the Apply it belongs to), prefilled
 * from the app's suggestion; accept stages each item exactly as the per-field cards did (one `draftVdpUpdate` per item,
 * in order), so Staged shows the same changes. Accept waits for the required inputs. Later puts the whole card off.
 * The title, question and suggestion line all read the same three counts (fields, prefilled, still yours).
 */
function valueRow(v: VdpCoverageRow, steps: readonly VdpStep[], card: ValueCard, ctx: NeedsContext, tier: ReviewTier): NeedRow {
  const { sourceId } = card;
  const many = steps.length > 1;
  const name = vdpName(v);
  const parts = steps.map((s) => {
    const all = inputsOf(s);
    const ins = card.slice ? all.slice(card.slice[0], card.slice[1]) : all;
    const values: Record<string, string> = {};
    for (const i of ins) if (i.suggested !== null) values[i.field] = i.suggested;
    return { s, ins, values, key: s.apply!.key };
  });
  // several items on one card: every field is named by its item ("Use case 1 · Target date"), so no two read alike. A header
  // item whose title already names its field ("Entitlement leveraged is not set") keeps the field alone. Twins get "(2)".
  const names = parts.map((p) => itemNameOf(p.s));
  const shownNames = names.map((nm, i) => (names.indexOf(nm) === i && names.lastIndexOf(nm) === i ? nm : `${nm} (${names.slice(0, i + 1).filter((x) => x === nm).length})`));
  const inputs: NeedInput[] = parts.flatMap((p, pi) =>
    p.ins.map((i) => ({ ...i, item: p.key, label: many && !shownNames[pi]!.toLowerCase().startsWith(i.label.toLowerCase()) ? `${shownNames[pi]} · ${i.label}` : i.label })),
  );
  const missing = inputs.filter((i) => i.required && i.suggested === null);
  const prefilled = inputs.filter((i) => i.suggested !== null);
  const bodyOf = (p: (typeof parts)[number]) => ({ itemKey: p.key, ...(Object.keys(p.values).length ? { values: p.values } : {}) });
  const labels = (xs: readonly NeedInput[]) => (xs.length > 3 ? `${xs.slice(0, 3).map((x) => x.label).join(', ')} and ${xs.length - 3} more` : joinWords(xs.map((x) => x.label)));
  const first = parts[0]!;
  const gap = first.s.gaps[0] ?? null;
  const n = inputs.length;
  const count = missing.length ? `${missing.length} of ${n} ${n === 1 ? 'value needs' : 'values need'} you` : `${n} ${n === 1 ? 'value' : 'values'} to confirm`;
  const partTag = card.part ? ` (${card.part.i} of ${card.part.of})` : '';
  const question = !many
    ? missing.length
      ? `What goes in ${joinWords(missing.map((m) => m.label))} for ${itemNameOf(first.s)}${partTag} (${v.companyName})?`
      : `${itemNameOf(first.s)}${partTag} on the ${name} VDP: use these values?`
    : missing.length
      ? `${count} on the ${name} VDP: what goes in them?`
      : `${count} on the ${name} VDP: use these?`;
  // one required enum left to fill and a handful of values: offer them as the alternates (a single item only)
  const only = !many && missing.length === 1 && missing[0]!.options.length && missing[0]!.options.length <= 3 ? first.ins.find((i) => i.field === missing[0]!.field)! : null;
  const choices: NeedChoice[] = only ? only.options.map((o, i) => ({ id: `opt:${i + 1}`, label: o, verb: 'accept', input: { values: { ...first.values, [only.field]: o } } })) : [];
  const accept = callVerb({ id: 'accept', label: missing.length ? 'Stage with my values' : many ? `Stage ${steps.length} items` : 'Stage it', kbd: 'a', primary: true, route: 'draftVdpUpdate', body: bodyOf(first), feature: 'vdp' });
  if (many) accept.calls = parts.slice(1).map((p) => ({ route: 'draftVdpUpdate' as const, params: {}, body: bodyOf(p) }));
  const shown = parts.slice(0, parts.length > 5 ? 4 : 5);
  const evidence = evidenceOf([
    ...shown.map((p): NeedEvidence => {
      const fields = p.ins.map((i) => (i.suggested !== null ? `${i.label} (suggested: ${clip(i.suggested, 40)})` : `${i.label} (needs you)`)).join(', ');
      return { label: itemNameOf(p.s), detail: clip([fields, p.s.gaps[0]?.why ?? p.s.detail].filter(Boolean).join(' · ')), kind: 'other' };
    }),
    shown.length < parts.length ? { label: 'And more', detail: `${parts.length - shown.length} more items on this VDP`, kind: 'other' } : null,
    { label: 'The VDP', detail: [name, v.status.label].join(' · '), url: v.url ?? null, kind: 'other' },
  ]);
  const basis = [...new Set(parts.flatMap((p) => p.s.suggestion?.basis ?? []))].slice(0, 3).join('; ');
  return needRow({
    kind: 'vdp_change',
    sourceId,
    reviewKind: 'vdp_value',
    title: many ? `${count} · ${v.companyName}` : `${first.s.title}${partTag} · ${v.companyName}`,
    why: clip(many ? `${n} fields on ${steps.length} items: ${prefilled.length} prefilled, ${missing.length} that only you can fill` : [gap?.why ?? first.s.detail, first.s.apply?.label].filter(Boolean).join(' · ')) ?? first.s.title,
    account: accountOf(v),
    opp: v.opportunityId ? { id: v.opportunityId, label: v.opportunityName ?? v.companyName, href: null } : null,
    verbs: [accept, laterVerb('vdp_change', sourceId, `VDP values: ${first.s.title}${many ? '' : partTag} · ${v.companyName}`.slice(0, 120), ctx, 'vdp')],
    groupKey: 'admin',
    urgency: KIND_URGENCY.vdp_change,
    since: sinceOf([v.lastActivityAt], ctx.nowMs),
    source: sourceOf(v),
    estimateMin: 1,
    confidence: missing.length ? 'guess' : 'likely',
    subject: `vdp:${v.vdpSlug}`,
    question,
    evidence,
    suggestion: prefilled.length
      ? {
          label: `${prefilled.length} of ${n} ${n === 1 ? 'field' : 'fields'} prefilled`,
          why: [basis || null, missing.length ? `Still needed: ${labels(missing)}` : null, 'It is staged for your push; nothing goes to VDP yet'].filter(Boolean).join(' · '),
          confidence: missing.length ? 'unsure' : 'likely',
        }
      : null,
    choices,
    inputs,
    batchKey: batchKeyOf('vdp_change', v.accountId, null, 'value'),
    batchWhy: null,
    estimateSec: Math.min(120, ESTIMATE_SEC_VDP.value + 10 * (steps.length - 1) + (missing.length ? 15 : 0)),
    reviewTier: tier,
    reviewScope: 'vdp',
  });
}

// ---- a company VDP lacks ----------------------------------------------------------------------------------------------

const slugOf = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'company';

/**
 * "<Company> is not in VDP": one card per company (VDP's own name equality), however many Org62 accounts propose it.
 * Accepting stages the one `create_company` (the first account's item); the other accounts are named in the evidence
 * and fall in once the company exists. Never pushes.
 */
function newCompanyRow(g: NewCompanyGroup, ctx: NeedsContext): NeedRow {
  const first = g.rows[0]!;
  const s = first.step;
  const apply = s.apply!;
  const sourceId = `newco:${slugOf(g.norm)}`;
  const inputs = inputsOf(s);
  const values: Record<string, string> = {};
  for (const i of inputs) if (i.suggested !== null) values[i.field] = i.suggested;
  const missing = inputs.filter((i) => i.required && i.suggested === null);
  const accounts = g.rows.length;
  const question = missing.length ? `What goes in ${joinWords(missing.map((m) => m.label))} to create “${g.name}” in VDP?` : `Create “${g.name}” in VDP?`;
  const only = missing.length === 1 && missing[0]!.options.length && missing[0]!.options.length <= 3 ? missing[0]! : null;
  const choices: NeedChoice[] = only ? only.options.map((o, i) => ({ id: `opt:${i + 1}`, label: o, verb: 'accept', input: { values: { ...values, [only.field]: o } } })) : [];
  const accept = callVerb({ id: 'accept', label: missing.length ? 'Stage with my value' : 'Stage it', kbd: 'a', primary: true, route: 'draftVdpUpdate', body: { itemKey: apply.key, ...(Object.keys(values).length ? { values } : {}) }, feature: 'vdp' });
  return needRow({
    kind: 'vdp_change',
    sourceId,
    reviewKind: 'vdp_new_company',
    title: first.title,
    why: [s.detail, accounts > 1 ? `${accounts} Org62 accounts, one company` : null].filter(Boolean).join(' · ') || s.title,
    account: first.accountId ? { id: first.accountId, label: g.name, href: `/deals/${first.accountId}` } : null,
    verbs: [accept, laterVerb('vdp_change', sourceId, `VDP: ${g.name}`.slice(0, 120), ctx, 'vdp')],
    groupKey: 'admin',
    urgency: KIND_URGENCY.vdp_change,
    since: sinceOf([], ctx.nowMs),
    estimateMin: 1,
    confidence: missing.length ? 'guess' : 'likely',
    // the first account's standing row (`vdp_change:new:<key>`) is the one Home would list: this subject covers it
    subject: `new:${first.key}`,
    question,
    evidence: evidenceOf([
      s.detail ? { label: 'Why', detail: clip(s.detail), kind: 'other' } : null,
      { label: accounts === 1 ? 'Org62 account' : 'Org62 accounts', detail: clip(g.rows.map((r) => r.accountId ?? r.key).join(' · ')), kind: 'org62' },
      first.children.length ? { label: 'Then', detail: clip(first.children.map((c) => c.title).join(' · ')), kind: 'other' } : null,
    ]),
    suggestion: { label: `Create “${g.name}”`, why: [missing.length ? `Still needed: ${missing.map((m) => m.label).join(', ')}` : null, 'It is staged for your push; nothing is created in VDP yet'].filter(Boolean).join(' · '), confidence: missing.length ? 'unsure' : 'likely' },
    choices,
    inputs,
    batchKey: batchKeyOf('vdp_change', first.accountId, null, 'new_company'),
    batchWhy: null,
    estimateSec: ESTIMATE_SEC_VDP.value,
    reviewTier: 2,
    reviewScope: 'vdp',
  });
}

// ---- assets -----------------------------------------------------------------------------------------------------------

const KIND_OF_SOURCE: Record<string, NeedEvidence['kind']> = { drive: 'doc', slack: 'slack', gmail: 'mail', calendar: 'calendar', gemini: 'note', org62: 'org62', other: 'other' };

function assetRow(a: { id: string; title: string; url: string; why: string; confidence: number; companyName: string; vdpName: string; accountId: string | null; vdpUrl: string | null; at: string | null; sources: VdpAssetCandidate['sources']; stage: string | null }, ctx: NeedsContext): NeedRow {
  const sourceId = `asset:${a.id}`;
  const params = { id: a.id };
  const sure = a.confidence >= 0.9 ? 'sure' : a.confidence >= 0.6 ? 'likely' : 'unsure';
  const confirm = a.stage === null;
  return needRow({
    kind: 'vdp_change',
    sourceId,
    reviewKind: 'vdp_asset',
    title: `${confirm ? 'Does' : 'Add'} “${clip(a.title, 80)}” ${confirm ? 'belong on' : 'to'} the ${a.vdpName} VDP${confirm ? '?' : ''}`,
    why: a.why,
    account: a.accountId ? { id: a.accountId, label: a.companyName, href: `/deals/${a.accountId}` } : null,
    verbs: [
      confirm
        ? callVerb({ id: 'accept', label: 'Yes, it belongs', kbd: 'a', primary: true, route: 'setVdpCandidate', params, body: { status: 'suggested' }, feature: 'vdp' })
        : callVerb({ id: 'accept', label: 'Stage the add', kbd: 'a', primary: true, route: 'draftVdpUpdate', body: { itemKey: a.stage }, feature: 'vdp' }),
      callVerb({ id: 'dismiss', label: 'Not for this VDP', kbd: 'x', route: 'setVdpCandidate', params, body: { status: 'dismissed' }, feature: 'vdp' }),
      laterVerb('vdp_change', sourceId, `VDP asset: ${a.title}`.slice(0, 120), ctx, 'vdp'),
    ],
    groupKey: 'admin',
    urgency: KIND_URGENCY.vdp_change,
    since: sinceOf([a.at], ctx.nowMs),
    source: a.vdpUrl ? { label: 'Open in VDP', url: a.vdpUrl } : null,
    estimateMin: 1,
    confidence: a.confidence >= 0.6 ? 'likely' : 'guess',
    subject: `asset:${a.id}`,
    question: confirm ? `Is “${clip(a.title, 80)}” a deliverable for ${a.companyName}?` : `Add “${clip(a.title, 80)}” to the ${a.vdpName} VDP?`,
    evidence: evidenceOf([
      { label: 'The link', detail: clip(a.url, 100), url: /^https?:\/\//i.test(a.url) ? a.url : null, kind: 'doc' },
      { label: 'Why', detail: clip(a.why), kind: 'other' },
      ...a.sources.slice(0, 3).map((s): NeedEvidence => ({ label: s.label, url: s.url, at: s.at, kind: KIND_OF_SOURCE[s.source] ?? 'other' })),
    ]),
    suggestion: confirm ? { label: 'Yes, it belongs', why: `${a.why} · it then waits to be added to the VDP`, confidence: sure } : { label: 'Stage the add', why: `${a.why} · staged for your push; nothing goes to VDP yet`, confidence: sure },
    choices: [],
    batchKey: batchKeyOf('vdp_change', a.accountId, null, 'asset'),
    batchWhy: null,
    estimateSec: ESTIMATE_SEC_VDP.asset,
    // backfill: a shared repository wants fewer, useful assets: never ahead of the items that block a VDP
    reviewTier: 3,
    reviewScope: 'vdp',
  });
}

/** An asset the coverage already holds as a change (confirmed, waiting to be added): stage it or drop it. */
function assetItemRow(v: VdpCoverageRow, a: VdpAssetItem, ctx: NeedsContext): NeedRow {
  return assetRow({ id: a.candidateId, title: a.title, url: a.url, why: a.why, confidence: a.confidence, companyName: v.companyName, vdpName: vdpName(v), accountId: v.accountId, vdpUrl: v.url, at: v.lastActivityAt, sources: [], stage: a.apply!.key }, ctx);
}

// ---- the lane ---------------------------------------------------------------------------------------------------------

export interface VdpReviewRows {
  rows: NeedRow[];
  /** The standing `vdp_change` rows (ids) the item rows replace: the VDPs that have an item question. */
  covered: Set<string>;
}

/** The VDP lane's item rows, and the standing company-level rows they make redundant. Empty without VDP in the context. */
export function vdpReviewRows(ctx: NeedsContext): VdpReviewRows {
  const cov = ctx.vdp;
  if (!cov) return { rows: [], covered: new Set() };
  const rows: NeedRow[] = [];
  const covered = new Set<string>();
  const live = (sourceId: string) => !isSnoozed(ctx, 'vdp_change', sourceId);
  for (const id of cov.identities ?? []) if (id.state === 'needs_you' && live(`identity:${id.key}`)) rows.push(identityRow(id, ctx));
  const recent = vdpRecency(ctx);
  for (const v of cov.vdps) {
    if (v.scope !== 'current') continue;
    const tier: ReviewTier = recent(v) ? 2 : 3;
    let asked = false;
    const values: VdpStep[] = [];
    for (const s of v.steps) {
      // nothing to type and nothing that looks wrong (a Generate waiting on its inputs): not a question
      if (!askable(s) || (reviewKindOf(s) === 'vdp_value' && !inputsOf(s).length)) continue;
      asked = true;
      if (reviewKindOf(s) === 'vdp_value') values.push(s);
      else {
        const row = stepRow(v, s, ctx, tier);
        if (live(row.id.slice('vdp_change:'.length))) rows.push(row);
      }
    }
    for (const row of values.length ? valueRows(v, values, ctx, tier) : []) if (live(row.id.slice('vdp_change:'.length))) rows.push(row);
    for (const a of v.assetItems ?? []) {
      if (a.state !== 'todo' || !a.apply || a.disabled || a.policy === 'auto') continue;
      asked = true;
      if (live(`asset:${a.candidateId}`)) rows.push(assetItemRow(v, a, ctx));
    }
    // a VDP with any item question (even one put off with Later) is asked those: its one-line company row only repeats them
    if (asked) covered.add(`vdp_change:vdp:${v.vdpSlug}`);
  }
  // a company VDP lacks: one card per company (not per Org62 account), unless the app cannot stage it (a handoff, autopilot's)
  for (const g of groupNewCompanies(cov.notInVdp)) {
    const first = g.rows[0]!;
    if (!askable(first.step)) continue;
    for (const r of g.rows) covered.add(`vdp_change:new:${r.key}`);
    const row = newCompanyRow(g, ctx);
    if (live(row.id.slice('vdp_change:'.length))) rows.push(row);
  }
  const byAccount = new Map(cov.vdps.map((v) => [v.vdpSlug, v] as const));
  for (const c of ctx.vdpCandidates ?? []) {
    if (c.status !== 'unsure' || !live(`asset:${c.id}`)) continue;
    const v = c.vdpSlug ? byAccount.get(c.vdpSlug) : undefined;
    if (v?.scope === 'current') covered.add(`vdp_change:vdp:${v.vdpSlug}`);
    rows.push(assetRow({ id: c.id, title: c.title, url: c.url, why: c.why, confidence: c.confidence, companyName: c.companyName, vdpName: v ? vdpName(v) : c.companyName, accountId: c.accountId ?? v?.accountId ?? null, vdpUrl: v?.url ?? null, at: c.firstSeenAt, sources: c.sources, stage: null }, ctx));
  }
  return { rows, covered };
}
