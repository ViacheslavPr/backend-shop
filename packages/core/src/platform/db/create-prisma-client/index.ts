import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../../../generated/prisma/client.ts';
import type { CreatePrismaClientOptions } from '../types.ts';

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
  const adapter = new PrismaPg({ connectionString });
  const { transactionMaxWaitMs } = options;
  return transactionMaxWaitMs === undefined
    ? new PrismaClient({ adapter })
    : new PrismaClient({ adapter, transactionOptions: { maxWait: transactionMaxWaitMs } });
}
