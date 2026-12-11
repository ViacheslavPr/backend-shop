import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ProblemDetails } from '@orders/contracts';
import type { LightMyRequestResponse } from 'fastify';
import { UUID_V4, bodyOf, createLogSink, expectProblem, freePort, isLogLine, parseLogLines, startServiceProcess } from '../../src/testing/index.ts';
import { buildTestApp } from '../support/test-app.ts';

const FIXTURE_DIR = fileURLToPath(new URL('../fixtures/service/', import.meta.url));

describe('parseLogLines', () => {
  it('keeps JSON object lines and skips blanks, plain text, scalars and null', () => {
    const output = ['{"msg":"a","level":30}', '', 'plain text', '42', 'null', '{broken', '{"msg":"b"}', ''].join('\n');

    expect(parseLogLines(output)).toEqual([{ msg: 'a', level: 30 }, { msg: 'b' }]);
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
    expect(sink.logLines()).toEqual([{ level: 30, msg: 'a' }, { level: 50, msg: 'b' }, { msg: 'c' }]);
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

describe('UUID_V4', () => {
  it('matches a version-4 UUID and nothing else', () => {
    expect(UUID_V4.test('0b8f3c0e-6a43-4f6e-9a77-3f3c1d2f9a11')).toBe(true);
    expect(UUID_V4.test('0b8f3c0e-6a43-1f6e-9a77-3f3c1d2f9a11')).toBe(false);
    expect(UUID_V4.test('0b8f3c0e-6a43-4f6e-7a77-3f3c1d2f9a11')).toBe(false);
    expect(UUID_V4.test('not-a-uuid')).toBe(false);
  });
});

describe('expectProblem and bodyOf', () => {
  async function respond(url: string): Promise<LightMyRequestResponse> {
    const testApp = buildTestApp();
    try {
      return await testApp.app.inject({ method: 'GET', url });
    } finally {
      await testApp.close();
    }
  }

  it('bodyOf returns the parsed JSON body', async () => {
    const response = await respond('/health');

    expect(bodyOf(response)).toEqual({ status: 'ok' });
  });

  it('expectProblem returns the parsed problem for a matching status and code', async () => {
    const response = await respond('/nope');

    const problem = expectProblem(response, 404, 'ROUTE_NOT_FOUND');

    expect(problem).toEqual(ProblemDetails.parse(response.json()));
    expect(problem.requestId).toBe(response.headers['x-request-id']);
  });

  it('expectProblem fails on a wrong status', async () => {
    const response = await respond('/nope');

    expect(() => expectProblem(response, 400, 'ROUTE_NOT_FOUND')).toThrow(/404/);
  });

  it('expectProblem fails on a wrong code', async () => {
    const response = await respond('/nope');

    expect(() => expectProblem(response, 404, 'OTHER_CODE')).toThrow(/ROUTE_NOT_FOUND/);
  });

  it('expectProblem fails on a non-problem response', async () => {
    const response = await respond('/health');

    expect(() => expectProblem(response, 200, 'X')).toThrow();
  });
});

describe('freePort', () => {
  it('returns a bindable port in the valid range', async () => {
    const port = await freePort();

    const server = createServer();
    await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => server.close(() => resolve()));
    expect(Number.isInteger(port)).toBe(true);
    expect(port).toBeGreaterThanOrEqual(1);
    expect(port).toBeLessThanOrEqual(65_535);
  });
});

describe('startServiceProcess', () => {
  it('runs node src/server.ts in cwd with exactly the given env and exposes output() and exited', async () => {
    const running = startServiceProcess({ cwd: FIXTURE_DIR, env: { PORT: '0' } });

    const exit = await running.exited;

    expect(exit).toEqual({ code: 1, signal: null });
    expect(running.output()).toContain('Invalid environment variables:');
    expect(running.output()).toContain('DATABASE_URL');
    expect(running.output()).toContain('PORT');
  });

  it('does not inherit the parent environment: a parent secret is invisible to the child', async () => {
    const previous = process.env['DATABASE_URL'];
    process.env['DATABASE_URL'] = 'postgresql://u:p@127.0.0.1:5433/inherited';
    try {
      const running = startServiceProcess({ cwd: FIXTURE_DIR, env: {} });

      await running.exited;

      expect(running.output()).toContain('DATABASE_URL: Invalid input: expected string, received undefined');
    } finally {
      if (previous === undefined) delete process.env['DATABASE_URL'];
      else process.env['DATABASE_URL'] = previous;
    }
  });

  it('runs the script given by entry instead of src/server.ts', async () => {
    const running = startServiceProcess({ cwd: FIXTURE_DIR, env: {}, entry: 'src/main.ts' });

    const exit = await running.exited;

    expect(exit).toEqual({ code: 0, signal: null });
    expect(running.output()).toContain('fixture main DATABASE_URL,LOG_LEVEL,SHUTDOWN_TIMEOUT_MS');
    expect(running.output()).not.toContain('Invalid environment variables');
  });

  it('reports a missing entry script as a failed process, not a silent success', async () => {
    const running = startServiceProcess({ cwd: FIXTURE_DIR, env: {}, entry: 'src/absent.ts' });

    const exit = await running.exited;

    expect(exit.code).not.toBe(0);
    expect(running.output()).toContain('absent.ts');
  });
});
