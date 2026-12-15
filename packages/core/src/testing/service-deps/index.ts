import { createLogger } from '../../platform/logger/create-logger/index.ts';
import { testPrisma } from '../db/index.ts';
import { createLogSink } from '../http/log-sink/index.ts';
import type { LoggedServiceDeps } from '../types.ts';

/**
 * What a service takes in tests that are not about its log lines: the test database and a real logger that writes
 * nothing. A test of the start/finish lines takes loggedServiceDeps() instead.
 */
export const testServiceDeps = {
  prisma: testPrisma,
  logger: createLogger({ service: 'core-test', level: 'silent' }),
};

/** The test database and a debug logger over an in-memory sink; operationLines() reads back the timing lines. */
export function loggedServiceDeps(): LoggedServiceDeps {
  const sink = createLogSink();
  const logger = createLogger({ service: 'core-test', level: 'debug', destination: sink.destination });
  return {
    prisma: testPrisma,
    logger,
    operationLines: () => sink.logLines().filter((line) => 'operation' in line),
  };
}
