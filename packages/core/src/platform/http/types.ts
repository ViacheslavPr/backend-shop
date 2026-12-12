import type { ChildProcess } from 'node:child_process';
import type { FastifyBaseLogger } from 'fastify';
import type { z } from 'zod';
import type { LogLevel } from '../logger/types.ts';
import type { LogLevelSchema } from '../process/env/env-schemas.ts';

export interface HttpAppOptions {
  readonly logger: FastifyBaseLogger;
}

export interface ProcessConfig {
  readonly databaseUrl: string;
  readonly logLevel?: LogLevel;
  readonly shutdownTimeoutMs: number;
}

export interface BaseConfig extends ProcessConfig {
  readonly port: number;
  readonly host: string;
}

export type BoundedIntegerSchema = z.ZodPipe<z.ZodPipe<z.ZodString, z.ZodTransform<number, string>>, z.ZodNumber>;

export interface ProcessEnvShape {
  readonly DATABASE_URL: z.ZodString;
  readonly LOG_LEVEL: typeof LogLevelSchema;
  readonly SHUTDOWN_TIMEOUT_MS: z.ZodDefault<BoundedIntegerSchema>;
}

export interface BaseEnvShape extends ProcessEnvShape {
  readonly PORT: z.ZodDefault<BoundedIntegerSchema>;
  readonly HOST: z.ZodDefault<z.ZodString>;
}

export interface PageDto<T> {
  readonly items: T[];
  readonly nextCursor: string | null;
}

/** What the client is told about a failure, before request-specific fields are added. */
export interface ProblemSpec {
  readonly status: number;
  readonly code: string;
  readonly detail?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly headers?: Readonly<Record<string, string>>;
}

export type Classifier = (error: unknown) => ProblemSpec | undefined;

export type FastifyStatusError = Error & { readonly code: string; readonly statusCode: number };

/** A problem already serialized, so sending it cannot fail on serialization. */
export interface SerializedProblem {
  readonly status: number;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface RequestValidationIssue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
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
  readonly disconnect: () => Promise<void>;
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

export type LogLine = Record<string, unknown>;

export interface LogSink {
  readonly destination: { write(chunk: string): void };
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  readonly logLines: () => LogLine[];
}

export interface ServiceExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export interface ServiceProcess {
  readonly child: ChildProcess;
  // stdout and stderr interleaved as received.
  readonly output: () => string;
  readonly exited: Promise<ServiceExit>;
}

export interface ServiceProcessOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  // Script path relative to cwd.
  readonly entry?: string;
}
