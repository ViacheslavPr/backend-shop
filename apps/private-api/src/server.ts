import { createRedisClient, createPrismaClient, createLogger, observeSlowRedisCommands } from '@orders/core';
import {
  buildShutdownDeps,
  createShutdownHandler,
  handleShutdownSignals,
  listenOrExit,
  loadConfigOrExit,
} from '@orders/core/http';
import { buildApp } from './app.ts';
import { loadConfig } from './config/index.ts';
import type { PrivateAppConfig } from './types.ts';

const SERVICE_NAME = 'private-api';

async function start(config: PrivateAppConfig): Promise<void> {
  const logger = createLogger({ service: SERVICE_NAME, level: config.logLevel });
  const prisma = createPrismaClient(config.databaseUrl, {
    slowQueries: { log: logger, thresholdMs: config.slowQueryMs },
  });
  observeSlowRedisCommands({ log: logger, thresholdMs: config.slowRedisMs });
  const redis = createRedisClient(config.redisUrl, logger);
  const app = buildApp({
    prisma,
    redis,
    logger,
    apiKey: config.apiKey,
    rateLimit: config.rateLimit,
    trustProxy: config.trustProxy,
  });
  const deps = buildShutdownDeps(app, { prisma, redis }, config.shutdownTimeoutMs);
  handleShutdownSignals(createShutdownHandler(deps));
  await listenOrExit(app, deps, { port: config.port, host: config.host });
}

await start(loadConfigOrExit(() => loadConfig(process.env)));
