import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShutdownHandler } from '../../../../http.ts';
import type { ShutdownDeps } from '../../../../http.ts';

const TIMEOUT_MS = 5000;

type Event =
  | 'closeApp'
  | 'disconnect'
  | `exit:${number}`
  | `info:${string}`
  | `error:${string}`;

interface Harness {
  readonly handler: (signal: NodeJS.Signals) => Promise<void>;
  readonly events: Event[];
  readonly infoCalls: unknown[][];
  readonly errorCalls: unknown[][];
  readonly exitCodes: number[];
  readonly disconnectCalls: () => number;
}

interface Behavior {
  readonly closeApp: () => Promise<void>;
  readonly disconnect: () => Promise<void>;
}

const resolves = (): Promise<void> => Promise.resolve();
const never = (): Promise<void> => new Promise<void>(() => undefined);
const rejectsWith = (message: string) => (): Promise<void> => Promise.reject(new Error(message));

function createHarness(behavior: Behavior): Harness {
  const events: Event[] = [];
  const infoCalls: unknown[][] = [];
  const errorCalls: unknown[][] = [];
  const exitCodes: number[] = [];
  let disconnects = 0;
  const deps: ShutdownDeps = {
    closeApp: async () => {
      events.push('closeApp');
      await behavior.closeApp();
    },
    disconnect: async () => {
      disconnects += 1;
      events.push('disconnect');
      await behavior.disconnect();
    },
    exit: (code) => {
      exitCodes.push(code);
      events.push(`exit:${code}`);
    },
    log: {
      info: (...args: unknown[]): void => {
        infoCalls.push(args);
        events.push(`info:${String(args.at(-1))}`);
      },
      error: (...args: unknown[]): void => {
        errorCalls.push(args);
        events.push(`error:${String(args.at(-1))}`);
      },
    },
    timeoutMs: TIMEOUT_MS,
  };
  return { handler: createShutdownHandler(deps), events, infoCalls, errorCalls, exitCodes, disconnectCalls: () => disconnects };
}

function errorOf(call: unknown[]): unknown {
  const first = call[0];
  return typeof first === 'object' && first !== null && 'err' in first ? first.err : undefined;
}

function errorMessages(calls: unknown[][]): unknown[] {
  return calls.map((call) => {
    const err = errorOf(call);
    return err instanceof Error ? err.message : err;
  });
}

function logText(calls: unknown[][]): string {
  return calls.map((call) => call.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ')).join('\n');
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('graceful shutdown', () => {
  it('logs the signal, closes the app, then disconnects, then exits 0 once', async () => {
    const h = createHarness({ closeApp: resolves, disconnect: resolves });

    await h.handler('SIGTERM');

    expect(h.infoCalls).toHaveLength(1);
    expect(h.infoCalls[0]).toEqual([{ signal: 'SIGTERM' }, expect.any(String)]);
    expect(h.errorCalls).toEqual([]);
    expect(h.events.filter((e) => !e.startsWith('info:'))).toEqual(['closeApp', 'disconnect', 'exit:0']);
    expect(h.exitCodes).toEqual([0]);
  });

  it('does not exit a second time when the timeout elapses after a normal completion', async () => {
    const h = createHarness({ closeApp: resolves, disconnect: resolves });
    await h.handler('SIGINT');

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 10);

    expect(h.exitCodes).toEqual([0]);
    expect(h.errorCalls).toEqual([]);
  });
});

describe('failures during shutdown', () => {
  it('logs a closeApp failure with err, still disconnects, exits 1', async () => {
    const h = createHarness({ closeApp: rejectsWith('close boom'), disconnect: resolves });

    await h.handler('SIGTERM');

    expect(errorMessages(h.errorCalls)).toEqual(['close boom']);
    expect(h.disconnectCalls()).toBe(1);
    expect(h.events.filter((e) => !e.startsWith('info:') && !e.startsWith('error:'))).toEqual(['closeApp', 'disconnect', 'exit:1']);
    expect(h.exitCodes).toEqual([1]);
  });

  it('logs a disconnect failure with err and exits 1', async () => {
    const h = createHarness({ closeApp: resolves, disconnect: rejectsWith('disconnect boom') });

    await h.handler('SIGTERM');

    expect(errorMessages(h.errorCalls)).toEqual(['disconnect boom']);
    expect(logText(h.errorCalls)).toContain('disconnect');
    expect(h.exitCodes).toEqual([1]);
  });

  it('logs both failures and exits 1 exactly once when closeApp and disconnect both reject', async () => {
    const h = createHarness({ closeApp: rejectsWith('close boom'), disconnect: rejectsWith('disconnect boom') });

    await h.handler('SIGTERM');

    expect(errorMessages(h.errorCalls)).toEqual(['close boom', 'disconnect boom']);
    expect(h.exitCodes).toEqual([1]);
  });

  it('exits 1 exactly once even if the timeout elapses after a failed shutdown', async () => {
    const h = createHarness({ closeApp: rejectsWith('close boom'), disconnect: resolves });
    await h.handler('SIGTERM');

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 10);

    expect(h.exitCodes).toEqual([1]);
  });
});

describe('second signal', () => {
  it('forces exit 1 immediately with an error log naming the second signal while closeApp is pending', async () => {
    const h = createHarness({ closeApp: never, disconnect: resolves });
    void h.handler('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.exitCodes).toEqual([]);

    await h.handler('SIGINT');

    expect(h.exitCodes).toEqual([1]);
    expect(h.errorCalls).toHaveLength(1);
    expect(logText(h.errorCalls)).toContain('second');
    expect(logText(h.errorCalls)).toContain('SIGINT');
    expect(h.infoCalls).toHaveLength(1);
    expect(h.disconnectCalls()).toBe(0);
  });

  it('does not exit again when the timeout later elapses after a forced exit', async () => {
    const h = createHarness({ closeApp: never, disconnect: resolves });
    void h.handler('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    await h.handler('SIGTERM');

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 10);

    expect(h.exitCodes).toEqual([1]);
  });
});

describe('shutdown timeout', () => {
  it('does not exit one millisecond before the timeout', async () => {
    const h = createHarness({ closeApp: never, disconnect: resolves });
    void h.handler('SIGTERM');

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);

    expect(h.exitCodes).toEqual([]);
    expect(h.errorCalls).toEqual([]);
  });

  it('exits 1 with an error log exactly at the timeout', async () => {
    const h = createHarness({ closeApp: never, disconnect: resolves });
    void h.handler('SIGTERM');
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);

    await vi.advanceTimersByTimeAsync(1);

    expect(h.exitCodes).toEqual([1]);
    expect(h.errorCalls).toHaveLength(1);
    expect(logText(h.errorCalls)).toContain('timeout');
  });

  it('exits only once when more time passes after the timeout', async () => {
    const h = createHarness({ closeApp: never, disconnect: resolves });
    void h.handler('SIGTERM');

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 10);

    expect(h.exitCodes).toEqual([1]);
  });

  it('exits 1 on timeout when disconnect hangs after closeApp succeeded', async () => {
    const h = createHarness({ closeApp: resolves, disconnect: never });
    void h.handler('SIGTERM');
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);

    expect(h.exitCodes).toEqual([1]);
    expect(h.disconnectCalls()).toBe(1);
  });
});
