import type { z } from 'zod';
import type { LogLevel } from '../logger/types.ts';
import type { LogLevelSchema, TrustProxySchema } from './env/env-schemas/index.ts';

export interface ProcessConfig {
  readonly databaseUrl: string;
  readonly logLevel?: LogLevel;
  readonly shutdownTimeoutMs: number;
  /** Statements slower than this are logged at warn. */
  readonly slowQueryMs: number;
  /** Redis commands slower than this are logged at warn. */
  readonly slowRedisMs: number;
}

export type BoundedIntegerSchema = z.ZodPipe<z.ZodPipe<z.ZodString, z.ZodTransform<number, string>>, z.ZodNumber>;

export interface ProcessEnvShape {
  readonly DATABASE_URL: z.ZodString;
  readonly LOG_LEVEL: typeof LogLevelSchema;
  readonly SHUTDOWN_TIMEOUT_MS: z.ZodPrefault<BoundedIntegerSchema>;
  readonly SLOW_QUERY_MS: z.ZodDefault<BoundedIntegerSchema>;
  readonly SLOW_REDIS_MS: z.ZodDefault<BoundedIntegerSchema>;
}

export type RateLimitMaxSchema = z.ZodPrefault<BoundedIntegerSchema>;

export interface BaseEnvShape extends ProcessEnvShape {
  readonly PORT: z.ZodDefault<BoundedIntegerSchema>;
  readonly HOST: z.ZodDefault<z.ZodString>;
  readonly TRUST_PROXY: typeof TrustProxySchema;
}

export interface ShutdownApp {
  readonly close: () => Promise<unknown>;
  readonly log: ShutdownLog;
}

export interface ShutdownClients {
  readonly redis: { readonly disconnect: () => void };
  readonly prisma: { readonly $disconnect: () => Promise<void> };
}

export interface ShutdownLog {
  readonly info: (context: object, message: string) => void;
  readonly error: (context: object, message: string) => void;
}

export interface ShutdownDeps {
  readonly closeApp: () => Promise<void>;
  readonly disconnectCache: () => Promise<void>;
  readonly disconnectDatabase: () => Promise<void>;
  readonly exit: (code: number) => void;
  readonly log: ShutdownLog;
  readonly timeoutMs: number;
}

export type ShutdownHandler = (signal: NodeJS.Signals) => Promise<void>;

export interface ExitGuard {
  readonly exit: (code: number) => void;
  readonly force: (reason: string) => void;
}

export interface ListenAddress {
  readonly port: number;
  readonly host: string;
}

/**
 * The part of a Fastify app listenOrExit uses. Structural on purpose: platform/process imports nothing of Fastify, not
 * even a type, so @orders/core/process reaches no Fastify file (lint rule core-entries-never-reach-fastify).
 */
export interface ListeningApp {
  listen(options: ListenAddress): Promise<unknown>;
  readonly log: { error(context: { readonly err: unknown }, message: string): void };
}
