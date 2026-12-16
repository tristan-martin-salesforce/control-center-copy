/**
 * Daily Review phase 3 (VDP): who is on a VDP (the tree's `aes`, else the mirror row's own people) and the words the
 * Remove AE guard shows. The shapes are the contract's (`VdpTreePerson`, `VdpPushHistory`, `RemoveVdpAeRequest`).
 */
import type { VdpCoveragePayload, VdpTreePerson } from '@/contract';

export type VdpPerson = VdpTreePerson;

/** The server's refusal of the last AE (src/server/vdp/owners-remove.ts), shown on the disabled ×. */
export const LAST_AE_REASON = 'A VDP needs one AE: add the new one first.';

/** Who is on a VDP: the tree's `aes` when it has any, else the mirror row's own people (the same list, read earlier). */
export function peopleOfVdp(cov: Pick<VdpCoveragePayload, 'tree' | 'vdps'>, vdpKey: string): { aes: VdpPerson[]; tas: VdpPerson[] } {
  for (const c of cov.tree) {
    const v = c.vdps.find((x) => x.key === vdpKey);
    if (v?.aes?.length) return { aes: v.aes, tas: v.tas ?? [] };
  }
  const row = cov.vdps.find((r) => (r as { slug?: string }).slug === vdpKey);
  const p = row?.summary?.people;
  const clean = (l: ReadonlyArray<{ name: string | null; email: string | null }> = []) => l.filter((x): x is VdpPerson => !!x.email);
  return { aes: clean(p?.aes), tas: clean(p?.tas) };
}
