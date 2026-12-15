import { describe, expect, it } from 'vitest';
import type { Prisma } from '../../../../generated/prisma/client.ts';
import { createLogger } from '../../logger/create-logger/index.ts';
import { LEVEL_WARN } from '../../../testing/http/log-levels/index.ts';
import { createLogSink, stableLogLine } from '../../../testing/http/log-sink/index.ts';
import { DEFAULT_SLOW_QUERY_MS } from '../../process/env/env-schemas/index.ts';
import { SLOW_QUERY_MESSAGE, slowQueryListener } from './index.ts';

// The comparison alone, with Prisma's query event built by hand: no timing in the test.

/** The production default: the boundary as it is shipped. */
const THRESHOLD_MS = DEFAULT_SLOW_QUERY_MS;
const QUERY = 'SELECT "id" FROM "products" WHERE "id" = $1';

function linesForStatementTaking(duration: number): readonly unknown[] {
  const sink = createLogSink();
  const log = createLogger({ service: 'db-test', level: 'info', destination: sink.destination });
  const event: Prisma.QueryEvent = { timestamp: new Date(0), query: QUERY, params: '[42]', duration, target: 'quaint' };
  slowQueryListener({ log, thresholdMs: THRESHOLD_MS })(event);
  return sink.logLines().map(stableLogLine);
}

describe('slowQueryListener', () => {
  it('a statement that took exactly the threshold is not slow', () => {
    expect(linesForStatementTaking(THRESHOLD_MS)).toEqual([]);
  });

  it('a statement one millisecond over it is, with the SQL text and never the parameters', () => {
    expect(linesForStatementTaking(THRESHOLD_MS + 1)).toEqual([
      { level: LEVEL_WARN, service: 'db-test', durationMs: THRESHOLD_MS + 1, query: QUERY, msg: SLOW_QUERY_MESSAGE },
    ]);
  });
});
