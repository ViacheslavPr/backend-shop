import { describe, expect, it } from 'vitest';
import { readmeSectionLines } from './index.ts';

const README = ['# title', 'before', '## Wanted', 'first', '### nested stays', 'last', '## Next', 'after'].join('\n');

describe('readmeSectionLines', () => {
  it('returns the lines between the heading and the next level-2 heading, nested headings included', () => {
    expect(readmeSectionLines(README, '## Wanted')).toEqual(['first', '### nested stays', 'last']);
  });

  it('runs to the end of the file when no level-2 heading follows', () => {
    expect(readmeSectionLines(README, '## Next')).toEqual(['after']);
  });

  it('returns nothing when the heading is absent or only a prefix of a line', () => {
    expect([readmeSectionLines(README, '## Missing'), readmeSectionLines(README, '## Want')]).toEqual([[], []]);
  });
});
