/**
 * The review's end screen, pure (tested in tests/review/end-derive.test.ts): the two hand-off buttons' words.
 * Both only stage a draft for the user to check: nothing is sent until they Apply or Push.
 */
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const hours = (h: number) => `${Math.round(h * 100) / 100} h`;

export const NOTHING_SENT = 'Nothing is sent until you Apply or Push. Both buttons only stage a draft for you to check.';

export interface StageText {
  title: string;
  sub: string;
  disabled: boolean;
}

/** "Stage 12 rows · 14.5 h as one batch" (or why it is off). `dcs`: the DCs that ride the batch. */
export function stageText(n: { count: number; hours: number; dcs: number; loaded: boolean }): StageText {
  if (!n.loaded) return { title: 'Checking what is ready…', sub: 'Reading your hours.', disabled: true };
  if (n.count <= 0) return { title: 'Nothing to stage', sub: 'No hours are ready to log right now.', disabled: true };
  return {
    title: `Stage ${plural(n.count, 'row')} · ${hours(n.hours)} as one batch`,
    sub: `${n.dcs > 0 ? `${plural(n.dcs, 'DC')} included. ` : ''}Staging does not send anything.`,
    disabled: false,
  };
}

export const vdpText = (n: number): { title: string; sub: string } => ({ title: `${plural(n, 'VDP item')} ready · Review & push`, sub: 'You see every change before it goes.' });

/** The end screen's line about backfill: how many older items remain if you stop here (null when none). */
export const backfillText = (n: number): { title: string; sub: string } | null =>
  n > 0 ? { title: `${plural(n, 'backfill item')} left`, sub: 'Older VDP items with nothing from this week behind them. Start them now, or leave them for another day.' } : null;
