import type { ChildProcess } from 'node:child_process';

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

/**
 * What a rejected Prisma operation reports, normalised for exact assertions.
 *
 * Prisma 7.10 with @prisma/adapter-pg puts the driver error into
 * `PrismaClientKnownRequestError.meta.driverAdapterError` (a DriverAdapterError whose `cause` holds
 * `kind`, `originalCode` (SQLSTATE), `originalMessage` and, for unique/FK/restrict violations,
 * `constraint.index` = PostgreSQL constraint name). There is no `meta.target` in adapter mode.
 */
export interface DbErrorInfo {
  readonly prismaCode: string;
  readonly kind: string | undefined;
  readonly pgCode: string | undefined;
  readonly constraint: string | undefined;
  readonly pgMessage: string | undefined;
}
