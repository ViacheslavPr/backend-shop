import { createLogger } from '../../../platform/logger/create-logger/index.ts';
import { createHttpApp } from '../../../http.ts';
import { createLogSink } from '../index.ts';
import type { LogLine } from '../index.ts';
import type { HttpAppOptions, ReadinessChecks } from '../../../platform/http/types.ts';
import type { TestApp } from '../../types.ts';

// Tests that are not about readiness get dependencies that are always up.
const ALWAYS_UP: ReadinessChecks = {
  database: async () => true,
  cache: async () => true,
};

// createHttpApp with a log sink; the test registers its own routes before app.ready().
export function buildTestApp(readiness: ReadinessChecks = ALWAYS_UP, options: Pick<HttpAppOptions, 'rateLimit' | 'trustProxy'> = {}): TestApp {
  const sink = createLogSink();
  const logger = createLogger({ service: 'http-kit-test', level: 'info', destination: sink.destination });
  const app = createHttpApp({ logger, readiness, ...options });
  return {
    app,
    rawLines: sink.rawLines,
    logLines: sink.logLines,
    close: async () => {
      await app.close();
    },
  };
}
