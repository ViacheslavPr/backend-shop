import type { FastifyBaseLogger, onRouteHookHandler } from 'fastify';
import type { CacheDeps } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import type { BaseConfig } from '@orders/core/http';

export interface PrivateAppDeps {
  /** Installed before any route, so it sees every one (route-coverage tests); production leaves it out. */
  readonly onRoute?: onRouteHookHandler;
  readonly prisma: PrismaClient;
  readonly logger: FastifyBaseLogger;
  readonly redis: CacheDeps['redis'];
  readonly apiKey: string;
}

export interface PrivateAppConfig extends BaseConfig {
  readonly apiKey: string;
  readonly redisUrl: string;
}
