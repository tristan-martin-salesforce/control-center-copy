/**
 * POST /needs/:id/decide, planned (pure): which existing route a row's verb runs, with the payload the page already
 * sends. The server dispatches the plan to that DataSource method, so a decision through the queue is exactly the
 * page's own (the same audit entry, the same Undo). Navigation verbs (Review, Open, How to fix) have no call: the
 * page navigates, and deciding one is refused.
 */
import type { DecideNeedRowRequest, NeedDispatchRoute, NeedRow, NeedVerb } from '@/contract';

export interface NeedPlanCall {
  route: NeedDispatchRoute;
  input: { params: Record<string, string>; body: Record<string, unknown> };
}

export interface NeedPlan extends NeedPlanCall {
  verb: NeedVerb;
  /** A grouped decision (a VDP card's several items): the calls that follow, in order. */
  then: NeedPlanCall[];
}

/** The `values` key of a grouped card's field (`NeedInput.item`). */
export const groupedKey = (item: string, field: string): string => `${item}::${field}`;

export type NeedPlanResult = { ok: true; plan: NeedPlan } | { ok: false; code: 'validation' | 'not_found'; message: string };

export function planNeedDecision(row: NeedRow, req: DecideNeedRowRequest): NeedPlanResult {
  // D-104: a pick among the row's alternates runs the verb the choice names, with the choice's input over its body
  const choice = req.verb !== 'answer' && req.choiceId ? (row.choices ?? []).find((c) => c.id === req.choiceId) : undefined;
  if (req.verb !== 'answer' && req.choiceId && !choice) return { ok: false, code: 'validation', message: `"${row.title}" has no alternate ${req.choiceId}` };
  const v = row.verbs.find((x) => x.id === (choice ? choice.verb : req.verb));
  if (!v) return { ok: false, code: 'validation', message: `"${row.title}" has no ${req.verb} (it offers ${row.verbs.map((x) => x.id).join(', ')})` };
  if (!v.call) return { ok: false, code: 'validation', message: `${v.label} opens ${v.href ?? 'its page'}; it is not decided here` };
  const body: Record<string, unknown> = { ...v.call.body, ...(choice?.input ?? {}) };
  if (!choice && req.verb === 'answer') {
    const pick = req.choiceId ?? (typeof body.choiceId === 'string' ? body.choiceId : undefined);
    if (!pick || !(v.choices ?? []).some((c) => c.id === pick)) return { ok: false, code: 'validation', message: 'Pick one of the offered answers' };
    body.choiceId = pick;
  }
  const extra = (v.calls ?? []).map((c) => ({ route: c.route, params: { ...c.params }, body: { ...c.body } as Record<string, unknown> }));
  if (req.values) {
    if (v.call.route !== 'draftVdpUpdate') return { ok: false, code: 'validation', message: `${v.label} takes no typed values` };
    if (row.inputs?.some((i) => i.item)) {
      // a grouped card: each typed value goes to the item it belongs to, and none may be left over
      const used = new Set<string>();
      for (const c of [{ body }, ...extra]) {
        const item = typeof c.body.itemKey === 'string' ? c.body.itemKey : null;
        if (!item) continue;
        const mine = Object.fromEntries(Object.entries(req.values).filter(([k]) => k.startsWith(`${item}::`) && used.add(k)).map(([k, x]) => [k.slice(item.length + 2), x]));
        if (Object.keys(mine).length) c.body.values = { ...(c.body.values as Record<string, string> | undefined), ...mine };
      }
      const stray = Object.keys(req.values).find((k) => !used.has(k));
      if (stray) return { ok: false, code: 'validation', message: `"${row.title}" has no field ${stray}` };
    } else body.values = { ...(body.values as Record<string, string> | undefined), ...req.values };
  }
  if (req.reason && (v.call.route === 'dismissTriage' || v.call.route === 'rejectDraft' || v.call.route === 'dismissMissed')) body.reason = req.reason;
  if (req.until && v.id === 'snooze' && (v.call.route === 'decideNeed' || v.call.route === 'itemAction')) body.until = req.until;
  return { ok: true, plan: { verb: v, route: v.call.route, input: { params: { ...v.call.params }, body }, then: extra.map((c) => ({ route: c.route, input: { params: c.params, body: c.body } })) } };
}
