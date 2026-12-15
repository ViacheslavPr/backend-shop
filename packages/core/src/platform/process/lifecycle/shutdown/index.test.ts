import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createShutdownHandler } from '../../../../http.ts';
import type { ShutdownDeps } from '../../../../http.ts';
import {
  CACHE_DISCONNECT_FAILED_MESSAGE,
  CLOSE_FAILED_MESSAGE,
  DATABASE_DISCONNECT_FAILED_MESSAGE,
  SHUTDOWN_COMPLETE_MESSAGE,
  SHUTTING_DOWN_MESSAGE,
  disconnectSafely,
} from './index.ts';
import { EXIT_FAILURE, EXIT_SUCCESS } from '../exit-codes/index.ts';
import { HTTP_SHUTDOWN_TIMEOUT_MS } from '../../env/env-schemas/index.ts';

type Event =
  | 'closeApp'
  | 'disconnectCache'
  | 'disconnectDatabase'
  | `exit:${number}`
  | `info:${string}`
  | `error:${string}`;

interface Harness {
  readonly handler: (signal: NodeJS.Signals) => Promise<void>;
  readonly events: Event[];
  readonly infoCalls: unknown[][];
  readonly errorCalls: unknown[][];
  readonly exitCodes: number[];
  readonly databaseDisconnects: () => number;
}

interface Behavior {
  readonly closeApp: () => Promise<void>;
  readonly disconnectCache: () => Promise<void>;
  readonly disconnectDatabase: () => Promise<void>;
}

const resolves = (): Promise<void> => Promise.resolve();
const never = (): Promise<void> => new Promise<void>(() => undefined);
const rejectsWith = (message: string) => (): Promise<void> => Promise.reject(new Error(message));

const OK: Behavior = { closeApp: resolves, disconnectCache: resolves, disconnectDatabase: resolves };

/** Where the fake deps record what happened. */
interface Recorder {
  readonly events: Event[];
  readonly infoCalls: unknown[][];
  readonly errorCalls: unknown[][];
  readonly exitCodes: number[];
}

function newRecorder(): Recorder {
  return { events: [], infoCalls: [], errorCalls: [], exitCodes: [] };
}

function createDeps(behavior: Behavior, recorder: Recorder): ShutdownDeps {
  const { events, infoCalls, errorCalls, exitCodes } = recorder;
  return {
    closeApp: async () => {
      events.push('closeApp');
      await behavior.closeApp();
    },
    // Not async on purpose: a cache client disconnects synchronously, so its throw must reach the step as a throw.
    disconnectCache: () => {
      events.push('disconnectCache');
      return behavior.disconnectCache();
    },
    disconnectDatabase: async () => {
      events.push('disconnectDatabase');
      await behavior.disconnectDatabase();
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
    timeoutMs: HTTP_SHUTDOWN_TIMEOUT_MS,
  };
}

function createHarness(behavior: Partial<Behavior>): Harness {
  const recorder = newRecorder();
  const { events, infoCalls, errorCalls, exitCodes } = recorder;
  const deps = createDeps({ ...OK, ...behavior }, recorder);
  return {
    handler: createShutdownHandler(deps),
    events,
    infoCalls,
    errorCalls,
    exitCodes,
    databaseDisconnects: () => events.filter((event) => event === 'disconnectDatabase').length,
  };
}

/** The step and exit events only, without log lines. */
function steps(events: readonly Event[]): Event[] {
  return events.filter((event) => !event.startsWith('info:') && !event.startsWith('error:'));
}

/** Each error log as [message, err.message]. */
function errorLines(calls: unknown[][]): unknown[][] {
  return calls.map((call) => {
    const err = errorOf(call);
    return [call.at(-1), err instanceof Error ? err.message : err];
  });
}

function errorOf(call: unknown[]): unknown {
  const first = call[0];
  return typeof first === 'object' && first !== null && 'err' in first ? first.err : undefined;
}

function logText(calls: unknown[][]): string {
  return calls
    .map((call) => call.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' '))
    .join('\n');
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('graceful shutdown', () => {
  it('logs the signal, closes the app, disconnects the cache, then the database, then exits 0 once', async () => {
    const h = createHarness({});

    await h.handler('SIGTERM');

    expect(h.infoCalls).toEqual([
      [{ signal: 'SIGTERM' }, SHUTTING_DOWN_MESSAGE],
      [{ signal: 'SIGTERM', exitCode: EXIT_SUCCESS, durationMs: 0 }, SHUTDOWN_COMPLETE_MESSAGE],
    ]);
    expect(h.errorCalls).toEqual([]);
    expect(steps(h.events)).toEqual(['closeApp', 'disconnectCache', 'disconnectDatabase', 'exit:0']);
    expect(h.exitCodes).toEqual([EXIT_SUCCESS]);
  });

  it('logs the completion line, with how long the shutdown took, before it exits', async () => {
    const closeTakesMs = 300;
    const slowClose = (): Promise<void> =>
      new Promise((resolve) => {
        setTimeout(resolve, closeTakesMs);
      });
    const h = createHarness({ closeApp: slowClose });

    const done = h.handler('SIGTERM');
    await vi.advanceTimersByTimeAsync(closeTakesMs);
    await done;

    expect(h.infoCalls.at(-1)).toEqual([
      { signal: 'SIGTERM', exitCode: EXIT_SUCCESS, durationMs: closeTakesMs },
      SHUTDOWN_COMPLETE_MESSAGE,
    ]);
    expect(h.events.slice(-2)).toEqual([`info:${SHUTDOWN_COMPLETE_MESSAGE}`, 'exit:0']);
  });

  it('a failed step still logs the completion line, with exit code 1', async () => {
    const h = createHarness({ disconnectCache: rejectsWith('cache down') });

    await h.handler('SIGTERM');

    expect(h.infoCalls.at(-1)).toEqual([
      { signal: 'SIGTERM', exitCode: EXIT_FAILURE, durationMs: 0 },
      SHUTDOWN_COMPLETE_MESSAGE,
    ]);
    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });

  it('does not exit a second time when the timeout elapses after a normal completion', async () => {
    const h = createHarness({});
    await h.handler('SIGINT');

    await vi.advanceTimersByTimeAsync(HTTP_SHUTDOWN_TIMEOUT_MS * 10);

    expect(h.exitCodes).toEqual([EXIT_SUCCESS]);
    expect(h.errorCalls).toEqual([]);
  });
});

describe('failures during shutdown', () => {
  it('logs a closeApp failure with err, still disconnects the cache and the database, exits 1', async () => {
    const h = createHarness({ closeApp: rejectsWith('close boom') });

    await h.handler('SIGTERM');

    expect(errorLines(h.errorCalls)).toEqual([[CLOSE_FAILED_MESSAGE, 'close boom']]);
    expect(steps(h.events)).toEqual(['closeApp', 'disconnectCache', 'disconnectDatabase', 'exit:1']);
    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });

  it('still disconnects the database when the cache step rejects, logs the cache failure on its own, exits 1', async () => {
    const h = createHarness({ disconnectCache: rejectsWith('cache boom') });

    await h.handler('SIGTERM');

    expect(errorLines(h.errorCalls)).toEqual([[CACHE_DISCONNECT_FAILED_MESSAGE, 'cache boom']]);
    expect(steps(h.events)).toEqual(['closeApp', 'disconnectCache', 'disconnectDatabase', 'exit:1']);
    expect(h.databaseDisconnects()).toBe(1);
    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });

  it('still disconnects the database when the cache step throws synchronously, exits 1', async () => {
    const h = createHarness({
      disconnectCache: () => {
        throw new Error('cache sync boom');
      },
    });

    await h.handler('SIGTERM');

    expect(errorLines(h.errorCalls)).toEqual([[CACHE_DISCONNECT_FAILED_MESSAGE, 'cache sync boom']]);
    expect(steps(h.events)).toEqual(['closeApp', 'disconnectCache', 'disconnectDatabase', 'exit:1']);
    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });

  it('logs a database failure on its own (cache succeeded) and exits 1', async () => {
    const h = createHarness({ disconnectDatabase: rejectsWith('database boom') });

    await h.handler('SIGTERM');

    expect(errorLines(h.errorCalls)).toEqual([[DATABASE_DISCONNECT_FAILED_MESSAGE, 'database boom']]);
    expect(steps(h.events)).toEqual(['closeApp', 'disconnectCache', 'disconnectDatabase', 'exit:1']);
    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });

  it('logs both disconnect failures with distinct messages and exits 1 exactly once', async () => {
    const h = createHarness({
      disconnectCache: rejectsWith('cache boom'),
      disconnectDatabase: rejectsWith('database boom'),
    });

    await h.handler('SIGTERM');

    expect(errorLines(h.errorCalls)).toEqual([
      [CACHE_DISCONNECT_FAILED_MESSAGE, 'cache boom'],
      [DATABASE_DISCONNECT_FAILED_MESSAGE, 'database boom'],
    ]);
    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });

  it('logs all three failures in step order and exits 1 exactly once when every step rejects', async () => {
    const h = createHarness({
      closeApp: rejectsWith('close boom'),
      disconnectCache: rejectsWith('cache boom'),
      disconnectDatabase: rejectsWith('database boom'),
    });

    await h.handler('SIGTERM');

    expect(errorLines(h.errorCalls)).toEqual([
      [CLOSE_FAILED_MESSAGE, 'close boom'],
      [CACHE_DISCONNECT_FAILED_MESSAGE, 'cache boom'],
      [DATABASE_DISCONNECT_FAILED_MESSAGE, 'database boom'],
    ]);
    expect(steps(h.events)).toEqual(['closeApp', 'disconnectCache', 'disconnectDatabase', 'exit:1']);
  });

  it('exits 1 exactly once even if the timeout elapses after a failed shutdown', async () => {
    const h = createHarness({ disconnectCache: rejectsWith('cache boom') });
    await h.handler('SIGTERM');

    await vi.advanceTimersByTimeAsync(HTTP_SHUTDOWN_TIMEOUT_MS * 10);

    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });
});

describe('disconnectSafely', () => {
  function logOnly(): {
    readonly events: Event[];
    readonly errorCalls: unknown[][];
    readonly deps: (behavior: Partial<Behavior>) => ShutdownDeps;
  } {
    const recorder = newRecorder();
    return {
      events: recorder.events,
      errorCalls: recorder.errorCalls,
      deps: (behavior) => createDeps({ ...OK, ...behavior }, recorder),
    };
  }

  it('disconnects the cache, then the database, and reports success', async () => {
    const h = logOnly();

    const result = await disconnectSafely(h.deps({}));

    expect(result).toBe(true);
    expect(h.events).toEqual(['disconnectCache', 'disconnectDatabase']);
    expect(h.errorCalls).toEqual([]);
  });

  it('still disconnects the database when the cache throws, logs it, reports failure and never throws', async () => {
    const h = logOnly();

    const result = await disconnectSafely(
      h.deps({
        disconnectCache: () => {
          throw new Error('cache sync boom');
        },
      }),
    );

    expect(result).toBe(false);
    expect(h.events).toEqual(['disconnectCache', `error:${CACHE_DISCONNECT_FAILED_MESSAGE}`, 'disconnectDatabase']);
    expect(errorLines(h.errorCalls)).toEqual([[CACHE_DISCONNECT_FAILED_MESSAGE, 'cache sync boom']]);
  });

  it('reports failure when only the database rejects, after the cache was disconnected', async () => {
    const h = logOnly();

    const result = await disconnectSafely(h.deps({ disconnectDatabase: rejectsWith('database boom') }));

    expect(result).toBe(false);
    expect(errorLines(h.errorCalls)).toEqual([[DATABASE_DISCONNECT_FAILED_MESSAGE, 'database boom']]);
    expect(h.events.filter((event) => !event.startsWith('error:'))).toEqual(['disconnectCache', 'disconnectDatabase']);
  });
});

describe('second signal', () => {
  it('forces exit 1 immediately with an error log naming the second signal while closeApp is pending', async () => {
    const h = createHarness({ closeApp: never });
    void h.handler('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    expect(h.exitCodes).toEqual([]);

    await h.handler('SIGINT');

    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
    expect(h.errorCalls).toHaveLength(1);
    expect(logText(h.errorCalls)).toContain('second');
    expect(logText(h.errorCalls)).toContain('SIGINT');
    expect(h.infoCalls).toHaveLength(1);
    expect(steps(h.events)).toEqual(['closeApp', 'exit:1']);
  });

  it('does not exit again when the timeout later elapses after a forced exit', async () => {
    const h = createHarness({ closeApp: never });
    void h.handler('SIGTERM');
    await vi.advanceTimersByTimeAsync(0);
    await h.handler('SIGTERM');

    await vi.advanceTimersByTimeAsync(HTTP_SHUTDOWN_TIMEOUT_MS * 10);

    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });
});

describe('shutdown timeout', () => {
  it('does not exit one millisecond before the timeout', async () => {
    const h = createHarness({ closeApp: never });
    void h.handler('SIGTERM');

    await vi.advanceTimersByTimeAsync(HTTP_SHUTDOWN_TIMEOUT_MS - 1);

    expect(h.exitCodes).toEqual([]);
    expect(h.errorCalls).toEqual([]);
  });

  it('exits 1 with an error log exactly at the timeout', async () => {
    const h = createHarness({ closeApp: never });
    void h.handler('SIGTERM');
    await vi.advanceTimersByTimeAsync(HTTP_SHUTDOWN_TIMEOUT_MS - 1);

    await vi.advanceTimersByTimeAsync(1);

    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
    expect(h.errorCalls).toHaveLength(1);
    expect(logText(h.errorCalls)).toContain('timeout');
  });

  it('exits only once when more time passes after the timeout', async () => {
    const h = createHarness({ closeApp: never });
    void h.handler('SIGTERM');

    await vi.advanceTimersByTimeAsync(HTTP_SHUTDOWN_TIMEOUT_MS * 10);

    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });

  it.each([
    ['the cache step hangs', { disconnectCache: never }, ['closeApp', 'disconnectCache', 'exit:1']],
    [
      'the database step hangs',
      { disconnectDatabase: never },
      ['closeApp', 'disconnectCache', 'disconnectDatabase', 'exit:1'],
    ],
  ] as const)('exits 1 on timeout when %s after closeApp succeeded', async (_name, behavior, expected) => {
    const h = createHarness(behavior);
    void h.handler('SIGTERM');

    await vi.advanceTimersByTimeAsync(HTTP_SHUTDOWN_TIMEOUT_MS);

    expect(steps(h.events)).toEqual(expected);
    expect(h.exitCodes).toEqual([EXIT_FAILURE]);
  });
});
