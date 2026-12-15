import { createRedisClient, createLogger, observeSlowRedisCommands } from '@orders/core';
import {
  buildShutdownDeps,
  createShutdownHandler,
  handleShutdownSignals,
  loadConfigOrExit,
} from '@orders/core/process';
import { loadConfig } from './config/index.ts';
import { createWorkerPrismaClient } from './outbox/processing/database-client/index.ts';
import { createWorkerLoop } from './outbox/processing/worker-loop/index.ts';
import { SERVICE_NAME, STARTED_MESSAGE } from './shared/service/index.ts';

const config = loadConfigOrExit(() => loadConfig(process.env));
const logger = createLogger({ service: SERVICE_NAME, level: config.logLevel });
const prisma = createWorkerPrismaClient(config.databaseUrl, {
  slowQueries: { log: logger, thresholdMs: config.slowQueryMs },
});
observeSlowRedisCommands({ log: logger, thresholdMs: config.slowRedisMs });
const redis = createRedisClient(config.redisUrl, logger);
const deps = { prisma, redis, logger };
const settings = {
  pollIntervalMs: config.pollIntervalMs,
  batchSize: config.batchSize,
  maxAttempts: config.maxAttempts,
  outboxRetentionHours: config.outboxRetentionHours,
  outboxCleanupIntervalMs: config.outboxCleanupIntervalMs,
};
const loop = createWorkerLoop(deps, settings);

handleShutdownSignals(
  createShutdownHandler(
    buildShutdownDeps({ close: () => loop.stop(), log: logger }, { redis, prisma }, config.shutdownTimeoutMs),
  ),
);
loop.start();
logger.info(settings, STARTED_MESSAGE);
