/**
 * Home's "Needs you" number and the sidebar's Home entry are the Review's today count (needsYouCount), never the
 * standing queue's total, and the standing company rows the grouped review replaced are not listed as waiting.
 * Placeholders only.
 */
import { describe, expect, it } from 'vitest';
import { NeedRow, type VdpCoverageRow, type VdpStep } from '@/contract';
import { vdpReviewRows } from '@/engines/needs/providers/vdp-review';
import { reviewQueue, withoutDuplicatedVdpChanges } from '@/engines/needs/review-order';
import { backfillRows, needsYouCount, reviewCount, withoutReviewedVdp } from '@/components/review/model';
import { navCount } from '@/components/shell/Sidebar';
import { NAV_GROUPS } from '@/components/shell/nav';
import { ctxOf } from '../needs/fixtures';

const step = (o: Partial<VdpStep> & Pick<VdpStep, 'id' | 'kind' | 'title'>): VdpStep => ({ detail: null, state: 'todo', who: 'app', apply: null, draftId: null, blockedBy: null, blockedReason: null, gaps: [], handoff: null, candidateIds: [], policy: 'suggest', suggestion: null, autopilot: null, check: 'missing', requires: [], disabled: null, section: 'header', parentKey: null, ...o }) as VdpStep;
const ENT = (slug: string) => step({ id: 'entitlement', kind: 'entitlement', title: 'Entitlement leveraged is not set', apply: { key: `${slug}:entitlement`, op: 'update_vdp_header', label: 'Set it', fields: [{ field: 'entitlement_leveraged', label: 'Entitlement leveraged', current: null, suggested: null, options: ['Flex'], required: true, multiline: false, fixed: false }] } as never });
const vdp = (slug: string, steps: VdpStep[]): VdpCoverageRow => ({ vdpSlug: slug, vdpId: `id-${slug}`, url: null, companyName: slug.toUpperCase(), fiscalYear: 27, fiscalQuarter: 4, accountId: `A-${slug}`, opportunityId: `O-${slug}`, opportunityName: 'opp', scope: 'current', gaps: [], steps, status: { state: 'open', open: 1, appCanFix: 1, waiting: 0, label: '1 open', nextReadAt: null }, assetItems: [], lastActivityAt: '2026-11-17T10:00:00.000Z' }) as unknown as VdpCoverageRow;
const standing = (slug: string): NeedRow => NeedRow.parse({ id: `vdp_change:vdp:${slug}`, kind: 'vdp_change', title: `Update the ${slug} VDP`, why: '1 item open', verbs: [{ id: 'review', label: 'Review', href: '/x' }], groupKey: 'admin', urgency: 0.3, since: '2026-11-17T10:00:00.000Z' });

describe('Home and the sidebar read the Review’s count', () => {
  const vdps = [vdp('acme', [ENT('acme')]), vdp('globex', [ENT('globex')]), vdp('quiet', [])];
  const ctx = ctxOf({ vdp: { vdps, notInVdp: [] } as never });
  const { rows: items, covered } = vdpReviewRows(ctx);
  const stand = [standing('acme'), standing('globex'), standing('quiet')];
  // the review as the server builds it: the standing rows minus the covered company rows, plus the item cards
  const review = reviewQueue([...withoutDuplicatedVdpChanges(stand, covered), ...items], 'all');

  it('the Home number and the sidebar Home entry equal the Review today count, not the standing total', () => {
    const home = NAV_GROUPS[0]!.items.find((i) => i.href === '/')!;
    expect(stand).toHaveLength(3);
    expect(reviewCount(review)).toBe(3);
    expect(needsYouCount(review, 44)).toBe(reviewCount(review));
    expect(navCount(undefined, home.count, needsYouCount(review, 44))).toBe(reviewCount(review));
    const reviewEntry = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.href === '/review')!;
    expect(navCount(undefined, reviewEntry.count, 99, reviewCount(review))).toBe(reviewCount(review));
  });

  it('while the review loads the standing total stands in', () => {
    expect(needsYouCount(undefined, 7)).toBe(7);
  });

  it('the backfill, when shown, is the Review’s backfill count', () => {
    const old = reviewQueue(items.map((r) => ({ ...r, reviewTier: 3 as const })), 'all');
    expect(backfillRows(old)).toHaveLength(2);
    expect(reviewCount(old)).toBe(0);
  });

  it('Home lists the company rows only of VDPs the review does not ask item questions of', () => {
    expect(withoutReviewedVdp(stand, review).map((r) => r.id)).toEqual(['vdp_change:vdp:quiet']);
    expect(withoutReviewedVdp(stand, undefined)).toHaveLength(3);
  });
});
