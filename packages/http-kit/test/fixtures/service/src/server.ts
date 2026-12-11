// Minimal service built only from @orders/http-kit pieces; spawned by start-server.test.ts via startServiceProcess.
import { z } from 'zod';
import { createLogger } from '@orders/logger';
import {
  baseEnvShape,
  createHttpApp,
  createShutdownHandler,
  handleShutdownSignals,
  listenOrExit,
  loadConfigOrExit,
  minBytesSecretSchema,
  parseEnv,
} from '../../../../src/index.ts';
import type { BaseConfig, ShutdownDeps } from '../../../../src/index.ts';

const FIXTURE_DEFAULT_PORT = 4321;
const MIN_TOKEN_BYTES = 8;

const EnvSchema = z.object({ ...baseEnvShape(FIXTURE_DEFAULT_PORT), FIXTURE_TOKEN: minBytesSecretSchema(MIN_TOKEN_BYTES) });

function loadConfig(): BaseConfig {
  const env = parseEnv(EnvSchema, process.env);
  return {
    port: env.PORT,
    host: env.HOST,
    databaseUrl: env.DATABASE_URL,
    logLevel: env.LOG_LEVEL,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  };
}

const config = loadConfigOrExit(loadConfig);
const logger = createLogger({ service: 'fixture-service', level: config.logLevel });
const app = createHttpApp({ logger });
const deps: ShutdownDeps = {
  closeApp: async () => {
    await app.close();
  },
  disconnect: async () => {
    logger.info('fixture disconnected');
  },
  exit: (code) => process.exit(code),
  log: app.log,
  timeoutMs: config.shutdownTimeoutMs,
};

handleShutdownSignals(createShutdownHandler(deps));
await listenOrExit(app, deps, { port: config.port, host: config.host });
