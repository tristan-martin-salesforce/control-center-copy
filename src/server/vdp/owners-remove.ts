/**
 * D-106 Remove AE (pure; the DataSources persist what it returns). One AE off one VDP, as ONE `set_vdp_owners` Outbox
 * item: the role's full AE list (VDP replaces it) without that email, guarded on the live list it was built from
 * (`before`; the adapter's live check refuses it as a conflict if VDP's list changed since). The TA is not sent, so it
 * stays as it is.
 *
 * Only ever your click (`removeVdpAe`): no gap suggests it, autopilot's door refuses it, and a staged one is never
 * withdrawn by a read (src/engines/vdp/status.ts). The product rule, stricter than VDP's own: a VDP keeps one AE, so
 * removing the last one is refused ("add the new one first": the add is its own item, and the two fold into one
 * full-list item when both are staged, so the call VDP gets always names the AE who stays).
 *
 * Folding: when an AE item for the same VDP is already staged (an add from "Add the AE", or an earlier removal) and it
 * was built on the list VDP still has, the new item starts from ITS list and replaces it (the old one is discarded
 * with a reason), keeping the old one's item key so the page still shows its step as staged.
 */
import type { ActionDestination, Draft, VdpActionInput } from '@/contract';
import { vdpLabel } from '@/engines/vdp/gaps';
import { ownersCallOf } from '@/engines/vdp/owners';
import { itemKey } from '@/engines/vdp/steps';
import { unsupportedReason, type VdpCapabilities } from '@/lib/vdp/capabilities';
import type { VdpSnapshot } from '@/lib/vdp/types';
import { invalid, notFound } from '@/server/errors';

import { destination, tabLink } from './coverage';

/** Why the staged item a removal replaced was discarded (shown on it in History). */
export const AE_FOLDED_REASON = 'Replaced: folded into one AE change';

const low = (e: string | null | undefined) => (e ?? '').trim().toLowerCase();
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const STAGED = new Set<Draft['status']>(['ready', 'failed']);
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** The AE emails a VDP lists now, lowercased and unique (people VDP lists without an email cannot be named in a call). */
export const liveAeEmails = (snap: Pick<VdpSnapshot, 'aes'>): string[] => [...new Set(snap.aes.map((p) => low(p.email)).filter(Boolean))];

export interface RemoveAePlan {
  dest: ActionDestination;
  /** The staged AE item this one replaces (discard it in the same change set), or null. */
  supersedes: Draft | null;
  /** Who is removed, as the item says it ("Dana Lee"). */
  name: string;
}

type AeEdit = { snap: VdpSnapshot | undefined; slug: string; drafts: readonly Draft[]; caps: VdpCapabilities };
type StagedAe = ReturnType<typeof stagedAeItem>;

/** The newest staged AE item for this VDP that was built on the list VDP still has (an add, a removal, a fold of both). */
function stagedAeItem(snap: VdpSnapshot, drafts: readonly Draft[], live: readonly string[]) {
  return drafts
    .filter((d) => STAGED.has(d.status))
    .map((d) => ({ d, call: ownersCallOf(d) }))
    .filter((x) => x.call?.field === 'account_executives' && (x.d.destination as { input?: { vdpSlug?: unknown } }).input?.vdpSlug === snap.slug && sameSet((x.call.before ?? []).map(low), live))
    .sort((a, b) => b.d.updatedAt.localeCompare(a.d.updatedAt))[0];
}

/** The one full-list item for `next`, guarded on `live`; it keeps a folded item's key so the page still shows its step as staged. */
function aeItem(snap: VdpSnapshot, live: string[], next: string[], staged: StagedAe, fallbackKey: string, labelTail: string, name: string): RemoveAePlan {
  const stagedInput = staged ? ((staged.d.destination as { input?: { itemKey?: unknown } }).input ?? {}) : {};
  const input: VdpActionInput = {
    vdpSlug: snap.slug,
    vdpId: snap.id,
    useCaseId: null,
    useCaseTitle: null,
    track: null,
    field: 'account_executives',
    before: live,
    value: next,
    changes: [{ field: 'account_executives', before: live, value: next }],
    itemKey: typeof stagedInput.itemKey === 'string' && stagedInput.itemKey ? stagedInput.itemKey : fallbackKey,
    candidateId: null,
    pending: null,
  };
  return { dest: destination('set_vdp_owners', { label: `${vdpLabel(snap)} · ${labelTail}`, url: tabLink(snap, 'header') }, input), supersedes: staged?.d ?? null, name };
}

const nAes = (n: number) => (n === 1 ? 'the AE' : `${n} AEs`);

export function planRemoveAe(o: AeEdit & { email: string }): RemoveAePlan {
  const snap = o.snap;
  if (!snap) throw notFound('VDP', o.slug);
  if (!o.caps.setOwners) throw invalid(unsupportedReason('set_vdp_owners'));
  const email = low(o.email);
  if (!EMAIL.test(email)) throw invalid(`${o.email} is not an email`);
  const live = liveAeEmails(snap);
  if (!live.includes(email)) throw invalid(`${email} is not listed as an AE on this VDP: nothing to remove`);

  // an AE item already staged for this VDP, built on the list VDP still has: start from its list and replace it
  const staged = stagedAeItem(snap, o.drafts, live);
  const base = staged ? staged.call!.emails.map(low) : live;
  if (!base.includes(email)) throw invalid(`Removing ${email} is staged already: review it on Activity ▸ VDP`);
  const next = base.filter((e) => e !== email);
  if (!next.length) throw invalid('A VDP needs one AE: add the new one first.');
  const name = snap.aes.find((p) => low(p.email) === email)?.name?.trim() || email;
  const added = next.filter((e) => !live.includes(e));
  return aeItem(snap, live, next, staged, itemKey.aeRemove(snap.slug), `Remove AE ${name}${added.length ? ` · with ${nAes(added.length)} to add` : ''}`, name);
}

/**
 * "+ Add AE": the AE(s) typed, added to the list the VDP will have after what is already staged for it. It folds the
 * way a removal does, so add plus remove on one VDP is ONE full-list call (the one that names every AE who stays).
 */
export function planAddAe(o: AeEdit & { emails: readonly string[] }): RemoveAePlan {
  const snap = o.snap;
  if (!snap) throw notFound('VDP', o.slug);
  if (!o.caps.setOwners) throw invalid(unsupportedReason('set_vdp_owners'));
  const typed = [...new Set(o.emails.map(low).filter(Boolean))];
  if (!typed.length) throw invalid('Type the AE’s email');
  const wrong = typed.find((e) => !EMAIL.test(e));
  if (wrong) throw invalid(`${wrong} is not an email`);
  const live = liveAeEmails(snap);
  const staged = stagedAeItem(snap, o.drafts, live);
  const base = staged ? staged.call!.emails.map(low) : live;
  const fresh = typed.filter((e) => !base.includes(e));
  if (!fresh.length) throw invalid(`${typed[0]} is on this VDP (or staged to be) already: nothing to add`);
  const next = [...base, ...fresh];
  const removed = live.filter((e) => !next.includes(e));
  const name = fresh.map((e) => snap.aes.find((p) => low(p.email) === e)?.name?.trim() || e).join(', ');
  return aeItem(snap, live, next, staged, itemKey.aeAdd(snap.slug), `Add AE ${name}${removed.length ? ` · with ${nAes(removed.length)} to remove` : ''}`, name);
}
