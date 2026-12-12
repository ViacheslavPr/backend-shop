import { z } from 'zod';
import { LOG_LEVELS } from '../../../logger/create-logger/index.ts';
import type { BaseEnvShape, BoundedIntegerSchema, ProcessEnvShape } from '../../types.ts';

const DEFAULT_HOST = '0.0.0.0';
const MIN_PORT = 1;
const MAX_PORT = 65_535;
// HTTP services finish a request well within 10 s; a service with longer work passes its own default.
export const HTTP_SHUTDOWN_TIMEOUT_MS = 10_000;
const MIN_SHUTDOWN_TIMEOUT_MS = 1;
const MAX_SHUTDOWN_TIMEOUT_MS = 600_000;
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
  };
}

/** Variables every HTTP service reads; spread into the service's own z.object. */
export function baseEnvShape(defaultPort: number): BaseEnvShape {
  return {
    PORT: boundedIntegerSchema(MIN_PORT, MAX_PORT).default(defaultPort),
    HOST: z.string().min(1).default(DEFAULT_HOST),
    ...processEnvShape(HTTP_SHUTDOWN_TIMEOUT_MS),
  };
}
