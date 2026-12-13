import type { FastifyBaseLogger, onRouteHookHandler } from 'fastify';
import type { CacheDeps } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import type { BaseConfig } from '@orders/core/http';

export interface PublicAppDeps {
  /** Installed before any route, so it sees every one (route-coverage tests); production leaves it out. */
  readonly onRoute?: onRouteHookHandler;
  readonly prisma: PrismaClient;
  readonly logger: FastifyBaseLogger;
  readonly redis: CacheDeps['redis'];
  readonly jwtSecret: string;
  readonly now: () => Date;
}

export interface PublicAppConfig extends BaseConfig {
  readonly jwtSecret: string;
  readonly redisUrl: string;
}

export interface IssuedTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly refreshExpiresAt: Date;
}

/** What checking an access token needs of the app's dependencies: the signing secret and the clock. */
export type TokenCheckDeps = Pick<PublicAppDeps, 'jwtSecret' | 'now'>;
