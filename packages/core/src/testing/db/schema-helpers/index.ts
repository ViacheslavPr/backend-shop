import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testDatabaseUrl, toDbErrorInfo } from '../index.ts';
import type { DbErrorInfo } from '../index.ts';
import type { CliResult } from '../../types.ts';
import { TEST_CLI_TIMEOUT_MS } from '../../timeouts/index.ts';
import { rejectionOf } from '../../rejection-of/index.ts';

/** Package-local helpers on top of the public `@orders/core/testing` entry. */

export async function captureDbError(operation: Promise<unknown>): Promise<DbErrorInfo> {
  return toDbErrorInfo(await rejectionOf(operation));
}

/** DbErrorInfo of a CHECK violation on `table` (Prisma 7.10 + adapter-pg report it as P2039, without the constraint). */
export function checkViolation(table: string, constraint: string): DbErrorInfo {
  return {
    prismaCode: 'P2039',
    kind: 'postgres',
    pgCode: '23514',
    constraint: undefined,
    pgMessage: `new row for relation "${table}" violates check constraint "${constraint}"`,
  };
}

/** DbErrorInfo of a UNIQUE violation of `constraint`. */
export function uniqueViolation(constraint: string): DbErrorInfo {
  return {
    prismaCode: 'P2002',
    kind: 'UniqueConstraintViolation',
    pgCode: '23505',
    constraint,
    pgMessage: `duplicate key value violates unique constraint "${constraint}"`,
  };
}

/** DbErrorInfo of an insert or update whose foreign key `constraint` on `table` points at no row. */
export function foreignKeyViolation(table: string, constraint: string): DbErrorInfo {
  return {
    prismaCode: 'P2003',
    kind: 'ForeignKeyConstraintViolation',
    pgCode: '23503',
    constraint,
    pgMessage: `insert or update on table "${table}" violates foreign key constraint "${constraint}"`,
  };
}

/** DbErrorInfo of a delete of a `table` row that `referencingTable` still references through `constraint` (ON DELETE RESTRICT). */
export function restrictViolation(table: string, constraint: string, referencingTable: string): DbErrorInfo {
  return {
    prismaCode: 'P2003',
    kind: 'RestrictViolation',
    pgCode: '23001',
    constraint,
    pgMessage: `update or delete on table "${table}" violates RESTRICT setting of foreign key constraint "${constraint}" on table "${referencingTable}"`,
  };
}

const packageDir = fileURLToPath(new URL('../../../..', import.meta.url));
const prismaBin = fileURLToPath(new URL('../../../../node_modules/.bin/prisma', import.meta.url));
const tsxBin = fileURLToPath(new URL('../../../../node_modules/.bin/tsx', import.meta.url));

/** Environment of the current worker with DATABASE_URL pointing at the test database. */
function testEnv(): NodeJS.ProcessEnv {
  return { ...process.env, DATABASE_URL: testDatabaseUrl };
}

/**
 * Environment of a fresh consumer process: DATABASE_URL is removed so the child loads it from
 * packages/core/.env itself, exactly like a process that has not imported the testing entry yet.
 */
function consumerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['DATABASE_URL'];
  return env;
}

/**
 * Runs a binary in this package directory.
 * TEST_CLI_TIMEOUT_MS turns a process that never exits (open connection) into `status: null`.
 */
function run(bin: string, args: readonly string[], env: NodeJS.ProcessEnv): CliResult {
  const result = spawnSync(bin, args, { cwd: packageDir, env, encoding: 'utf8', timeout: TEST_CLI_TIMEOUT_MS });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

/** Runs the Prisma CLI of this package against the test database. */
export function runPrismaCli(args: readonly string[]): CliResult {
  return run(prismaBin, args, testEnv());
}

/** Runs `tsx` in this package with DATABASE_URL pointing at the test database. */
export function runTsx(args: readonly string[]): CliResult {
  return run(tsxBin, args, testEnv());
}

/** Runs `tsx` in this package as a fresh consumer would (DATABASE_URL comes from .env, not the worker). */
export function runTsxAsConsumer(args: readonly string[]): CliResult {
  return run(tsxBin, args, consumerEnv());
}

/** Runs the current Node binary (no tsx loader) in this package directory, so Node's own resolver is used. */
export function runNode(args: readonly string[]): CliResult {
  return run(process.execPath, args, testEnv());
}
