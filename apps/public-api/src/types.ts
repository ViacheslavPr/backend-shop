import type { FastifyBaseLogger } from 'fastify';
import type { CacheDeps } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import type { BaseConfig } from '@orders/core/http';

export interface AppDeps {
  readonly prisma: PrismaClient;
  readonly logger: FastifyBaseLogger;
  readonly redis: CacheDeps['redis'];
  readonly jwtSecret: string;
  readonly now: () => Date;
}

export interface AppConfig extends BaseConfig {
  readonly jwtSecret: string;
  readonly redisUrl: string;
}

export interface IssuedTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly refreshExpiresAt: Date;
}
