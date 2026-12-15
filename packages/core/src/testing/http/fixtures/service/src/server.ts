// Minimal service built only from @orders/core/http pieces; spawned by start-server.test.ts via startServiceProcess.
import { z } from 'zod';
import { createLogger } from '@orders/core';
import {
  baseEnvShape,
  buildShutdownDeps,
  createHttpApp,
  createShutdownHandler,
  handleShutdownSignals,
  listenOrExit,
  loadConfigOrExit,
  minBytesSecretSchema,
  parseEnv,
} from '../../../../../http.ts';
import type { BaseConfig, ShutdownClients } from '../../../../../http.ts';

const FIXTURE_DEFAULT_PORT = 4321;
const MIN_TOKEN_BYTES = 8;

const EnvSchema = z.object({
  ...baseEnvShape(FIXTURE_DEFAULT_PORT),
  FIXTURE_TOKEN: minBytesSecretSchema(MIN_TOKEN_BYTES),
});

function loadConfig(): BaseConfig {
  const env = parseEnv(EnvSchema, process.env);
  return {
    port: env.PORT,
    host: env.HOST,
    databaseUrl: env.DATABASE_URL,
    logLevel: env.LOG_LEVEL,
    shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
    trustProxy: env.TRUST_PROXY,
    slowQueryMs: env.SLOW_QUERY_MS,
    slowRedisMs: env.SLOW_REDIS_MS,
  };
}

const config = loadConfigOrExit(loadConfig);
const logger = createLogger({ service: 'fixture-service', level: config.logLevel });
// The fixture has no real database or cache, so its readiness stand-ins are always up.
const app = createHttpApp({
  logger,
  readiness: { database: async () => true, cache: async () => true },
  trustProxy: config.trustProxy,
});
// Stand-ins for Redis and prisma that log what reached them; FIXTURE_CACHE_DISCONNECT_FAILS=1 makes the cache throw
// the way a synchronous ioredis disconnect would.
const cacheDisconnectFails = process.env['FIXTURE_CACHE_DISCONNECT_FAILS'] === '1';
const clients: ShutdownClients = {
  redis: {
    disconnect: () => {
      logger.info('fixture cache disconnected');
      if (cacheDisconnectFails) throw new Error('fixture cache disconnect failed');
    },
  },
  prisma: {
    $disconnect: async () => {
      logger.info('fixture database disconnected');
    },
  },
};
const deps = buildShutdownDeps(app, clients, config.shutdownTimeoutMs);

handleShutdownSignals(createShutdownHandler(deps));
await listenOrExit(app, deps, { port: config.port, host: config.host });
