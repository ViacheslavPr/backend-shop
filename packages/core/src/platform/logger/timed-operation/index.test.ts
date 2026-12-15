import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEVEL_DEBUG } from '../../../testing/http/log-levels/index.ts';
import { createLogSink, stableLogLine } from '../../../testing/http/log-sink/index.ts';
import { rejectionOf } from '../../../testing/rejection-of/index.ts';
import { createLogger } from '../create-logger/index.ts';
import { REQUEST_ID_LOG_KEY, runWithLogContext } from '../log-context/index.ts';
import { OPERATION_FINISHED_MESSAGE, OPERATION_STARTED_MESSAGE, timedOperation } from './index.ts';

const RUN_MS = 250;
const FIELDS = { operation: 'order.create', userId: 7 } as const;

function debugLogger(): { logger: ReturnType<typeof createLogger>; lines: () => unknown[] } {
  const sink = createLogSink();
  const logger = createLogger({ service: 'timed-test', level: 'debug', destination: sink.destination });
  return { logger, lines: () => sink.logLines().map(stableLogLine) };
}

/** An operation that takes RUN_MS of the faked monotonic clock. */
async function takesRunMs<T>(value: () => T): Promise<T> {
  await new Promise((resolve) => {
    setTimeout(resolve, RUN_MS);
  });
  return value();
}

async function runAdvancingClock<T>(operation: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(RUN_MS);
  return operation;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('timedOperation', () => {
  it('returns the result between a start line and a finish line with outcome success and durationMs', async () => {
    const { logger, lines } = debugLogger();

    const result = await runAdvancingClock(timedOperation(logger, FIELDS, async () => takesRunMs(() => 'done')));

    expect(result).toBe('done');
    expect(lines()).toEqual([
      { level: LEVEL_DEBUG, service: 'timed-test', ...FIELDS, msg: OPERATION_STARTED_MESSAGE },
      {
        level: LEVEL_DEBUG,
        service: 'timed-test',
        ...FIELDS,
        outcome: 'success',
        durationMs: RUN_MS,
        msg: OPERATION_FINISHED_MESSAGE,
      },
    ]);
  });

  it('rethrows the very error and still writes the finish line, with outcome failure', async () => {
    const { logger, lines } = debugLogger();
    const failure = new Error('boom');

    const settled = timedOperation(logger, FIELDS, async () =>
      takesRunMs(() => {
        throw failure;
      }),
    );
    const rejection = rejectionOf(settled);
    await vi.advanceTimersByTimeAsync(RUN_MS);

    expect(await rejection).toBe(failure);
    expect(lines()).toEqual([
      { level: LEVEL_DEBUG, service: 'timed-test', ...FIELDS, msg: OPERATION_STARTED_MESSAGE },
      {
        level: LEVEL_DEBUG,
        service: 'timed-test',
        ...FIELDS,
        outcome: 'failure',
        durationMs: RUN_MS,
        msg: OPERATION_FINISHED_MESSAGE,
      },
    ]);
  });

  it('both lines carry the request id of the ambient context', async () => {
    const { logger, lines } = debugLogger();

    await runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'req-timed' }, async () =>
      runAdvancingClock(timedOperation(logger, FIELDS, async () => takesRunMs(() => undefined))),
    );

    expect(lines()).toEqual([
      expect.objectContaining({ [REQUEST_ID_LOG_KEY]: 'req-timed', msg: OPERATION_STARTED_MESSAGE }),
      expect.objectContaining({ [REQUEST_ID_LOG_KEY]: 'req-timed', msg: OPERATION_FINISHED_MESSAGE }),
    ]);
  });

  it('writes nothing at info level: both lines are debug', async () => {
    const sink = createLogSink();
    const logger = createLogger({ service: 'timed-test', level: 'info', destination: sink.destination });

    await runAdvancingClock(timedOperation(logger, FIELDS, async () => takesRunMs(() => undefined)));

    expect(sink.rawLines).toEqual([]);
  });
});
