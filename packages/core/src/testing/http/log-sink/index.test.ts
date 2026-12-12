import { describe, expect, it } from 'vitest';
import { createLogSink, isLogLine, parseLogLines } from './index.ts';
import { LEVEL_ERROR, LEVEL_INFO } from '../log-levels/index.ts';

describe('parseLogLines', () => {
  it('keeps JSON object lines and skips blanks, plain text, scalars and null', () => {
    const output = ['{"msg":"a","level":30}', '', 'plain text', '42', 'null', '{broken', '{"msg":"b"}', ''].join('\n');

    expect(parseLogLines(output)).toEqual([{ msg: 'a', level: LEVEL_INFO }, { msg: 'b' }]);
  });

  it('returns an empty list for empty output', () => {
    expect(parseLogLines('')).toEqual([]);
  });
});

describe('createLogSink', () => {
  it('collects raw chunks and parses them into log lines, skipping blank lines', () => {
    const sink = createLogSink();

    sink.destination.write('{"level":30,"msg":"a"}\n{"level":50,"msg":"b"}\n');
    sink.destination.write('\n  \n{"msg":"c"}');

    expect(sink.rawLines).toEqual(['{"level":30,"msg":"a"}\n{"level":50,"msg":"b"}\n', '\n  \n{"msg":"c"}']);
    expect(sink.logLines()).toEqual([{ level: LEVEL_INFO, msg: 'a' }, { level: LEVEL_ERROR, msg: 'b' }, { msg: 'c' }]);
  });

  it('starts empty and is cleared by truncating rawLines', () => {
    const sink = createLogSink();
    sink.destination.write('{"msg":"x"}\n');

    sink.rawLines.length = 0;

    expect(sink.logLines()).toEqual([]);
  });

  it('keeps two sinks apart', () => {
    const first = createLogSink();
    const second = createLogSink();

    first.destination.write('{"msg":"only-first"}\n');

    expect(first.logLines()).toEqual([{ msg: 'only-first' }]);
    expect(second.logLines()).toEqual([]);
  });
});

describe('isLogLine', () => {
  it.each([[{}], [{ msg: 'x' }]])('accepts the object %j', (value) => {
    expect(isLogLine(value)).toBe(true);
  });

  it.each([[null], [undefined], ['text'], [5], [true]])('rejects %j', (value) => {
    expect(isLogLine(value)).toBe(false);
  });
});
