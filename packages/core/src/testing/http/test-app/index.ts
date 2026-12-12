import { createLogger } from '../../../platform/logger/create-logger/index.ts';
import { createHttpApp } from '../../../http.ts';
import { createLogSink } from '../index.ts';
import type { LogLine } from '../index.ts';
import type { TestApp } from '../../types.ts';

// createHttpApp with a log sink; the test registers its own routes before app.ready().
export function buildTestApp(): TestApp {
  const sink = createLogSink();
  const logger = createLogger({ service: 'http-kit-test', level: 'info', destination: sink.destination });
  const app = createHttpApp({ logger });
  return {
    app,
    rawLines: sink.rawLines,
    logLines: sink.logLines,
    close: async () => {
      await app.close();
    },
  };
}
