import { createRedisClient } from '@orders/cache';
import { createPrismaClient } from '@orders/database';
import { buildShutdownDeps, createShutdownHandler, handleShutdownSignals, loadConfigOrExit } from '@orders/http-kit/process';
import { createLogger } from '@orders/logger';
import { loadConfig } from './config.ts';
import { createWorkerLoop } from './outbox/processing/worker-loop.ts';

const config = loadConfigOrExit(() => loadConfig(process.env));
const logger = createLogger({ service: 'worker', level: config.logLevel });
const prisma = createPrismaClient(config.databaseUrl);
const redis = createRedisClient(config.redisUrl, logger);
const deps = { prisma, redis, logger };
const settings = { pollIntervalMs: config.pollIntervalMs, batchSize: config.batchSize, maxAttempts: config.maxAttempts };
const loop = createWorkerLoop(deps, settings);

handleShutdownSignals(
  createShutdownHandler(buildShutdownDeps({ close: () => loop.stop(), log: logger }, { redis, prisma }, config.shutdownTimeoutMs)),
);
loop.start();
logger.info(settings, 'worker started');
