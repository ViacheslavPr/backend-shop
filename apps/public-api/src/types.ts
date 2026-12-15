import type { FastifyBaseLogger, onRouteHookHandler } from 'fastify';
import type { CacheDeps } from '@orders/core';
import type { PrismaClient } from '@orders/core';
import type { BaseConfig, RateLimit } from '@orders/core/http';

export interface PublicAppDeps {
  /** Installed before any route, so it sees every one (route-coverage tests); production leaves it out. */
  readonly onRoute?: onRouteHookHandler;
  readonly prisma: PrismaClient;
  readonly logger: FastifyBaseLogger;
  readonly redis: CacheDeps['redis'];
  readonly jwtSecret: string;
  readonly now: () => Date;
  readonly rateLimits: PublicRateLimits;
  /** TRUST_PROXY: the proxies whose X-Forwarded-For names the client IP, the rate-limit key; empty trusts none. */
  readonly trustProxy: readonly string[];
}

/** Per-client-IP limits of the public API, each counted apart from the others. */
export interface PublicRateLimits {
  /** Every route no other limit names. */
  readonly global: RateLimit;
  /** POST /auth/login and POST /auth/register together: the password-guessing routes. */
  readonly credentials: RateLimit;
  /** POST /auth/refresh and POST /auth/logout together. */
  readonly session: RateLimit;
}

export interface PublicAppConfig extends BaseConfig {
  readonly jwtSecret: string;
  readonly redisUrl: string;
  readonly rateLimits: PublicRateLimits;
}

export interface IssuedTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly refreshExpiresAt: Date;
}

/** What checking an access token needs of the app's dependencies: the signing secret and the clock. */
export type TokenCheckDeps = Pick<PublicAppDeps, 'jwtSecret' | 'now'>;
