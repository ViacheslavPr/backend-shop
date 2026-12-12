import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../../generated/prisma/client.ts';
import type { CreatePrismaClientOptions } from '../types.ts';

/**
 * How long node-postgres may take to open a connection before it gives up (its default is to wait forever, so a host
 * that accepts and never answers would keep every connection it got, one per abandoned /ready probe, until the pool is
 * full). Longer than DATABASE_PING_TIMEOUT_MS: the ping answers /ready first, this frees the connection afterwards.
 */
export const DATABASE_CONNECT_TIMEOUT_MS = 3_000;

/**
 * How far the connect timeout stays past a longer `transactionMaxWaitMs`. pg-pool also applies its connect timeout to
 * waiting for a free pool slot: equal deadlines would leave it to timer order whether $transaction fails with P2028 or
 * with pg-pool's non-Prisma error; this margin makes Prisma's maxWait always fire first.
 */
export const CONNECT_TIMEOUT_PAST_MAX_WAIT_MS = 500;

function connectTimeoutMs(transactionMaxWaitMs = 0): number {
  return Math.max(DATABASE_CONNECT_TIMEOUT_MS, transactionMaxWaitMs + CONNECT_TIMEOUT_PAST_MAX_WAIT_MS);
}

/**
 * A Prisma client over node-postgres. `transactionMaxWaitMs` is how long `$transaction` may wait to
 * get a connection before it fails with P2028; Prisma's default (2000 ms) applies when it is omitted.
 */
export function createPrismaClient(
  connectionString: string | undefined = process.env['DATABASE_URL'],
  options: CreatePrismaClientOptions = {},
): PrismaClient {
  if (connectionString === undefined || connectionString === '') {
    throw new Error('DATABASE_URL is not set');
  }
  const { transactionMaxWaitMs } = options;
  const adapter = new PrismaPg({ connectionString, connectionTimeoutMillis: connectTimeoutMs(transactionMaxWaitMs) });
  return transactionMaxWaitMs === undefined
    ? new PrismaClient({ adapter })
    : new PrismaClient({ adapter, transactionOptions: { maxWait: transactionMaxWaitMs } });
}
