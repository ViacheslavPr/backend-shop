import { createRedisClient } from '@orders/cache';
import { createPrismaClient } from '@orders/database';
import { buildShutdownDeps, createShutdownHandler, handleShutdownSignals, listenOrExit, loadConfigOrExit } from '@orders/http-kit';
import { createLogger } from '@orders/logger';
import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import type { AppConfig } from './types.ts';

const SERVICE_NAME = 'public-api';

async function start(config: AppConfig): Promise<void> {
  const logger = createLogger({ service: SERVICE_NAME, level: config.logLevel });
  const prisma = createPrismaClient(config.databaseUrl);
  const redis = createRedisClient(config.redisUrl, logger);
  const app = buildApp({ prisma, redis, logger, jwtSecret: config.jwtSecret, now: () => new Date() });
  const deps = buildShutdownDeps(app, { prisma, redis }, config.shutdownTimeoutMs);
  handleShutdownSignals(createShutdownHandler(deps));
  await listenOrExit(app, deps, { port: config.port, host: config.host });
}

await start(loadConfigOrExit(() => loadConfig(process.env)));
