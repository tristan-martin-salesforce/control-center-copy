/**
 * The "Use cases with a question" row: the title takes the flexible space and truncates on one line (it had basis 0
 * with break-words, so the meta text's max-content squeezed it to ~2 characters). jsdom has no layout, so this reads
 * the classes the row passes.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = readFileSync(path.resolve(__dirname, '../../src/components/time/UseCasesView.tsx'), 'utf8');
const classOf = (testid: string) => new RegExp(`className="([^"]+)"[^>]*data-testid="${testid}"`).exec(src)?.[1].split(' ') ?? [];

describe('Use cases with a question ▸ row', () => {
  it('the title grows from a real basis, can shrink, truncates and never breaks per letter', () => {
    const cls = classOf('use-case-question-title');
    expect(cls).toContain('min-w-0');
    expect(cls).toContain('truncate');
    expect(cls.some((c) => /^flex-\[1_1_[\d.]+rem\]$/.test(c))).toBe(true);
    expect(cls).not.toContain('break-words');
  });
  it('the meta truncates instead of pushing the title to zero', () => {
    const cls = classOf('use-case-question-meta');
    expect(cls).toContain('min-w-0');
    expect(cls).toContain('truncate');
  });
});
