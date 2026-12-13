import { describe, expect, it } from 'vitest';
import { blockStarts, cellsOf, headingOf, sectionBodies, tablesOf, withoutFencedCode } from './index.ts';

describe('headingOf', () => {
  it('reads the level and the trimmed title of an ATX heading', () => {
    // Act + Assert
    expect(headingOf('### Open questions  ')).toEqual({ level: 3, title: 'Open questions' });
  });

  it('is undefined for a line that is not a heading', () => {
    // Act + Assert
    expect([headingOf('#hashtag'), headingOf('text'), headingOf('####### seven')]).toEqual([undefined, undefined, undefined]);
  });
});

describe('cellsOf', () => {
  it('splits a table row into trimmed cells, outer pipes dropped', () => {
    // Act + Assert
    expect(cellsOf('| F1 |  Fix it | done |')).toEqual(['F1', 'Fix it', 'done']);
  });

  // GFM: an unescaped pipe splits the row even inside a code span; only `\|` keeps a pipe in its cell.
  it('splits on every unescaped pipe, code spans included, and keeps an escaped pipe (the escape removed)', () => {
    // Act + Assert
    expect(cellsOf('| `a | b` | `x \\| y` | c \\| d |')).toEqual(['`a', 'b`', '`x | y`', 'c | d']);
  });

  it('does not let an unmatched backtick swallow the cells after it', () => {
    // Act + Assert
    expect(cellsOf("| D9 | don't ` here | done |")).toEqual(['D9', "don't ` here", 'done']);
  });
});

describe('tablesOf', () => {
  it('reads a header followed by its separator, then the body rows with their 1-based lines', () => {
    // Arrange
    const lines = ['intro', '| Id | Status |', '|---|:---:|', '| A1 | done |', '| A2 | open |', '', '| no | separator |'];

    // Act + Assert
    expect(tablesOf(lines)).toEqual([
      {
        header: ['Id', 'Status'],
        rows: [
          { line: 4, cells: ['A1', 'done'] },
          { line: 5, cells: ['A2', 'open'] },
        ],
      },
    ]);
  });
});

describe('sectionBodies', () => {
  it('collects the body of every matching section up to the next heading of the same or a higher level', () => {
    // Arrange
    const lines = ['## Open questions', 'a', '### Sub', 'b', '## Other', 'c', '# Open questions', 'd'];

    // Act + Assert
    expect(sectionBodies(lines, /^open questions$/i)).toEqual([[1, 2, 3], [7]]);
  });
});

describe('blockStarts', () => {
  it('starts a block at every bullet, its text running over continuation lines', () => {
    // Arrange
    const lines = ['- first', '  goes on', '- second', '', 'text'];

    // Act + Assert
    expect(blockStarts(lines, [0, 1, 2, 3, 4])).toEqual([
      { line: 1, text: 'first   goes on' },
      { line: 3, text: 'second' },
    ]);
  });

  it('starts a block at every paragraph when the section has no bullet', () => {
    // Arrange
    const lines = ['One', 'two.', '', 'Three.'];

    // Act + Assert
    expect(blockStarts(lines, [0, 1, 2, 3])).toEqual([
      { line: 1, text: 'One two.' },
      { line: 4, text: 'Three.' },
    ]);
  });
});

describe('withoutFencedCode', () => {
  it('blanks every fenced block, fences included, and keeps the line count', () => {
    // Arrange
    const lines = ['before', '```ts', '- [ ] not a box', '```', '~~~', 'x', '~~~', 'after'];

    // Act + Assert
    expect(withoutFencedCode(lines)).toEqual(['before', '', '', '', '', '', '', 'after']);
  });

  it('closes a fence only on the marker that opened it', () => {
    // Arrange
    const lines = ['~~~', '```', 'inside', '~~~', 'after', '```', 'code', '~~~', '```', 'end'];

    // Act + Assert
    expect(withoutFencedCode(lines)).toEqual(['', '', '', '', 'after', '', '', '', '', 'end']);
  });
});
