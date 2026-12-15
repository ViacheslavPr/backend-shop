import { isIP } from 'node:net';
import { z } from 'zod';
import { LOG_LEVELS } from '../../../logger/log-levels/index.ts';
import type { BaseEnvShape, BoundedIntegerSchema, ProcessEnvShape, RateLimitMaxSchema } from '../../types.ts';

const DEFAULT_HOST = '0.0.0.0';
const MIN_PORT = 1;
const MAX_PORT = 65_535;
// HTTP services finish a request well within 10 s; a service with longer work passes its own default.
export const HTTP_SHUTDOWN_TIMEOUT_MS = 10_000;
const MIN_SHUTDOWN_TIMEOUT_MS = 1;
const MAX_SHUTDOWN_TIMEOUT_MS = 600_000;
const MIN_RATE_LIMIT_MAX = 1;
const MAX_RATE_LIMIT_MAX = 1_000_000;
/** A statement that takes longer is logged at warn as 'slow query' (SLOW_QUERY_MS). */
export const DEFAULT_SLOW_QUERY_MS = 200;
/** A Redis command that takes longer is logged at warn as 'slow redis command' (SLOW_REDIS_MS). */
export const DEFAULT_SLOW_REDIS_MS = 50;
export const MIN_SLOW_THRESHOLD_MS = 0;
export const MAX_SLOW_THRESHOLD_MS = 60_000;
// Digits only: Number() would also accept ' 3000', '0x10', '1e3', '+80'.
const DIGITS_ONLY = /^\d+$/;

export function boundedIntegerSchema(min: number, max: number): BoundedIntegerSchema {
  return z
    .string()
    .regex(DIGITS_ONLY, 'must contain digits only')
    .transform(Number)
    .pipe(z.number().int().min(min).max(max));
}

// Bytes, not characters: key strength depends on the encoded length. The length is checked on the trimmed value so
// padding whitespace does not count as entropy; the value itself is returned as provided. The message never echoes it.
export function minBytesSecretSchema(minBytes: number): z.ZodString {
  return z.string().refine((value) => Buffer.byteLength(value.trim(), 'utf8') >= minBytes, {
    message: `must be at least ${minBytes} bytes`,
  });
}

/** Requests per window a service allows one client; the default goes through the same bounds as an env value. */
export function rateLimitMaxSchema(defaultMax: number): RateLimitMaxSchema {
  return boundedIntegerSchema(MIN_RATE_LIMIT_MAX, MAX_RATE_LIMIT_MAX).prefault(String(defaultMax));
}

// proxy-addr's named ranges, which Fastify's trustProxy accepts beside addresses and networks.
const PROXY_RANGE_NAMES: readonly string[] = ['loopback', 'linklocal', 'uniquelocal'];
const IPV4 = 4;
const IPV4_MAX_PREFIX = 32;
const IPV6_MAX_PREFIX = 128;
const CIDR_PREFIX = /^\d{1,3}$/;
const TRUST_PROXY_MESSAGE = `must list proxy addresses or networks (CIDR), or ${PROXY_RANGE_NAMES.join(', ')}`;

function isNetwork(entry: string): boolean {
  const [address = '', prefix, ...rest] = entry.split('/');
  const version = isIP(address);
  if (version === 0 || rest.length > 0) {
    return false;
  }
  const maxPrefix = version === IPV4 ? IPV4_MAX_PREFIX : IPV6_MAX_PREFIX;
  return prefix === undefined || (CIDR_PREFIX.test(prefix) && Number(prefix) <= maxPrefix);
}

function proxyEntriesOf(value: string): string[] {
  return value === '' ? [] : value.split(',').map((entry) => entry.trim());
}

/**
 * The proxies whose X-Forwarded-For is believed, comma-separated: addresses, CIDR networks or a named range; empty
 * trusts none. A list, never "true": trusting every hop makes the client-written leftmost entry the client IP, so a
 * client could pick a new rate-limit key per request.
 */
export const TrustProxySchema = z
  .string()
  .default('')
  .refine((value) => proxyEntriesOf(value).every((entry) => PROXY_RANGE_NAMES.includes(entry) || isNetwork(entry)), {
    message: TRUST_PROXY_MESSAGE,
  })
  .transform(proxyEntriesOf);

// An empty LOG_LEVEL means "unset", as in platform/logger.
export const LogLevelSchema = z
  .union([z.literal(''), z.enum(LOG_LEVELS)])
  .optional()
  .transform((level) => (level === '' ? undefined : level));

/**
 * Variables every service process reads (no HTTP listener); spread into the service's own z.object.
 * The shutdown default depends on the longest unit of work the service lets finish on a graceful stop.
 */
export function processEnvShape(defaultShutdownTimeoutMs: number): ProcessEnvShape {
  return {
    DATABASE_URL: z.string().min(1),
    LOG_LEVEL: LogLevelSchema,
    // prefault: the default goes through the same bounds as a value from the environment.
    SHUTDOWN_TIMEOUT_MS: boundedIntegerSchema(MIN_SHUTDOWN_TIMEOUT_MS, MAX_SHUTDOWN_TIMEOUT_MS).prefault(
      String(defaultShutdownTimeoutMs),
    ),
    SLOW_QUERY_MS: boundedIntegerSchema(MIN_SLOW_THRESHOLD_MS, MAX_SLOW_THRESHOLD_MS).default(DEFAULT_SLOW_QUERY_MS),
    SLOW_REDIS_MS: boundedIntegerSchema(MIN_SLOW_THRESHOLD_MS, MAX_SLOW_THRESHOLD_MS).default(DEFAULT_SLOW_REDIS_MS),
  };
}

/** Variables every HTTP service reads; spread into the service's own z.object. */
export function baseEnvShape(defaultPort: number): BaseEnvShape {
  return {
    PORT: boundedIntegerSchema(MIN_PORT, MAX_PORT).default(defaultPort),
    HOST: z.string().min(1).default(DEFAULT_HOST),
    TRUST_PROXY: TrustProxySchema,
    ...processEnvShape(HTTP_SHUTDOWN_TIMEOUT_MS),
  };
}
