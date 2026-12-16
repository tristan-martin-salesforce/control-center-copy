/**
 * vdp_change: one row per VDP that needs you, and per account or opp not in VDP yet (GET /deals/vdp: status `open`;
 * the same set `vdpNeedYouCount` counts for the Activity badge). Review opens Activity ▸ VDP ▸ Changes, where the
 * push and its confirm live: nothing is applied from the queue (*tenet: Nothing leaves without approval*, D-60).
 */
import type { NeedRow, VdpCoverageRow, VdpNotInVdpRow } from '@/contract';
import { normalizeCompanyName } from '@/lib/vdp/company-name';
import { isSnoozed, laterVerb, needRow, sinceOf, verb } from '../row';
import type { NeedProvider, NeedsContext } from '../types';
import { KIND_URGENCY } from '../urgency';

const HREF = '/activity?view=vdp';
const items = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;

function vdpRow(v: VdpCoverageRow, ctx: NeedsContext): NeedRow {
  const first = v.steps.find((s) => s.state !== 'waiting') ?? v.steps[0];
  const sourceId = `vdp:${v.vdpSlug}`;
  return needRow({
    kind: 'vdp_change',
    sourceId,
    title: `Update the ${v.companyName} VDP`,
    why: [`${items(v.status.open)} open`, v.status.appCanFix ? `${v.status.appCanFix} the app can push` : null, first?.title ?? null].filter(Boolean).join(' · '),
    account: v.accountId ? { id: v.accountId, label: v.companyName, href: `/deals/${v.accountId}` } : null,
    opp: v.opportunityId ? { id: v.opportunityId, label: v.opportunityName ?? v.companyName, href: null } : null,
    verbs: [verb({ id: 'review', label: 'Review', kbd: 'a', primary: true, href: HREF, feature: 'vdp' }), laterVerb('vdp_change', sourceId, `VDP: ${v.companyName}`, ctx, 'vdp')],
    groupKey: 'admin',
    urgency: KIND_URGENCY.vdp_change,
    since: sinceOf([v.lastActivityAt], ctx.nowMs),
    source: v.url ? { label: 'Open in VDP', url: v.url } : null,
    estimateMin: Math.max(1, v.status.open * 2),
  });
}

/** The company a "<Company> is not in VDP" row proposes to create. */
export const newCompanyNameOf = (r: Pick<VdpNotInVdpRow, 'title'>): string => r.title.replace(/ is not in VDP$/, '');

export interface NewCompanyGroup {
  /** The name VDP would create it under (the first row's). */
  name: string;
  /** VDP's own equality (`normalizeCompanyName`): "Acme Corp" and "Acme, Inc." are one company. */
  norm: string;
  /** Every open row that proposes this company, in the order they came (several Org62 accounts can map to one company). */
  rows: VdpNotInVdpRow[];
}

/**
 * The open "<Company> is not in VDP" rows (the ones whose first item is the company to create), one group per company:
 * two Org62 accounts that map to the same company are one question, not two identical cards.
 */
export function groupNewCompanies(rows: readonly VdpNotInVdpRow[]): NewCompanyGroup[] {
  const groups = new Map<string, NewCompanyGroup>();
  for (const r of rows) {
    if (r.status.state !== 'open' || r.step.kind !== 'create_company') continue;
    const name = newCompanyNameOf(r);
    const norm = normalizeCompanyName(name) || name.toLowerCase();
    const g = groups.get(norm);
    if (g) g.rows.push(r);
    else groups.set(norm, { name, norm, rows: [r] });
  }
  return [...groups.values()];
}

function notInVdpRow(r: VdpNotInVdpRow, ctx: NeedsContext, also = 0): NeedRow {
  const sourceId = `new:${r.key}`;
  return needRow({
    kind: 'vdp_change',
    sourceId,
    title: r.title,
    why: [r.step.title, r.children.length ? `then ${items(r.children.length)}` : null, also ? `${also} more Org62 ${also === 1 ? 'account maps' : 'accounts map'} to it` : null].filter(Boolean).join(' · '),
    account: r.accountId ? { id: r.accountId, label: r.title, href: `/deals/${r.accountId}` } : null,
    verbs: [verb({ id: 'review', label: 'Review', kbd: 'a', primary: true, href: HREF, feature: 'vdp' }), laterVerb('vdp_change', sourceId, `VDP: ${r.title}`, ctx, 'vdp')],
    groupKey: 'admin',
    urgency: KIND_URGENCY.vdp_change,
    since: sinceOf([], ctx.nowMs),
    estimateMin: 2 + r.children.length,
  });
}

export const vdpChangeProvider: NeedProvider = {
  kind: 'vdp_change',
  feature: 'vdp',
  run(ctx) {
    const c = ctx.vdp;
    if (!c) return [];
    // a company proposed for several Org62 accounts is one row (the first's), not identical twins
    const dup = new Map(groupNewCompanies(c.notInVdp).map((g) => [g.rows[0]!.key, g.rows.length - 1] as const));
    const seen = new Set(groupNewCompanies(c.notInVdp).flatMap((g) => g.rows.slice(1).map((r) => r.key)));
    return [
      ...c.vdps.filter((v) => v.status.state === 'open' && !isSnoozed(ctx, 'vdp_change', `vdp:${v.vdpSlug}`)).map((v) => vdpRow(v, ctx)),
      ...c.notInVdp.filter((r) => r.status.state === 'open' && !seen.has(r.key) && !isSnoozed(ctx, 'vdp_change', `new:${r.key}`)).map((r) => notInVdpRow(r, ctx, dup.get(r.key) ?? 0)),
    ];
  },
};
