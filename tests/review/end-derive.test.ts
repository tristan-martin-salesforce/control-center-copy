import { describe, expect, it } from 'vitest';
import { navCount } from '@/components/shell/Sidebar';
import { NAV_DESTINATIONS } from '@/components/shell/nav';
import { NOTHING_SENT, stageText, vdpText } from '@/components/review/end-derive';

describe('the Review nav item', () => {
  it('sits in the sidebar with its own count and the g r chord', () => {
    const item = NAV_DESTINATIONS.find((i) => i.href === '/review')!;
    expect(item).toMatchObject({ label: 'Review', chord: 'g r', count: 'review' });
    expect(navCount(undefined, item.count, 27, 11)).toBe(11);
    expect(NAV_DESTINATIONS.filter((i) => i.chord === 'g r')).toHaveLength(1);
  });
});

describe('the end screen', () => {
  it('names the batch: rows, hours, DCs, and that staging sends nothing', () => {
    expect(stageText({ count: 12, hours: 14.5, dcs: 2, loaded: true })).toEqual({ title: 'Stage 12 rows · 14.5 h as one batch', sub: '2 DCs included. Staging does not send anything.', disabled: false });
    expect(stageText({ count: 1, hours: 1, dcs: 0, loaded: true }).title).toBe('Stage 1 row · 1 h as one batch');
  });

  it('is off while it reads, and when nothing is ready', () => {
    expect(stageText({ count: 0, hours: 0, dcs: 0, loaded: false }).disabled).toBe(true);
    expect(stageText({ count: 0, hours: 0, dcs: 0, loaded: true })).toMatchObject({ title: 'Nothing to stage', disabled: true });
  });

  it('counts the VDP items to push, and says Nothing is sent', () => {
    expect(vdpText(4).title).toBe('4 VDP items ready · Review & push');
    expect(vdpText(1).title).toBe('1 VDP item ready · Review & push');
    expect(NOTHING_SENT).toContain('Nothing is sent until you Apply or Push');
  });
});
