import type { FastifyBaseLogger } from 'fastify';
import type { CacheDeps } from '@orders/cache';
import type { PrismaClient } from '@orders/database';
import type { BaseConfig } from '@orders/http-kit';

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
