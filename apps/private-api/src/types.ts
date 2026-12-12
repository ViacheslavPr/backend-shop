import type { FastifyBaseLogger } from 'fastify';
import type { CacheDeps } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import type { BaseConfig } from '@orders/core/http';

export interface AppDeps {
  readonly prisma: PrismaClient;
  readonly logger: FastifyBaseLogger;
  readonly redis: CacheDeps['redis'];
  readonly apiKey: string;
}

export interface AppConfig extends BaseConfig {
  readonly apiKey: string;
  readonly redisUrl: string;
}
