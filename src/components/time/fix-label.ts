/** Pure label helper for lane 1's groups (kept apart from fix-derive so a test of it does not load the engines). */
/**
 * A group's label with its state: a group whose fiscal quarter has ended is tagged "overdue" (the one state a day can be
 * in here; colour is the lane's, never per group). Internal never is. `today` absent: no tag.
 */
export const groupLabelOf = (g: { label: string; kind: string; due: string }, today?: string): string => (today && g.kind !== 'internal' && g.due && g.due < today ? `${g.label} · overdue` : g.label);
