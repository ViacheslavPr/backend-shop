import type { FastifyInstance } from 'fastify';
import { createLogger } from '@orders/logger';
import { createHttpApp } from '../../src/index.ts';
import { createLogSink } from '../../src/testing/index.ts';
import type { LogLine } from '../../src/testing/index.ts';

export interface TestApp {
  readonly app: FastifyInstance;
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  readonly logLines: () => LogLine[];
  readonly close: () => Promise<void>;
}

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
