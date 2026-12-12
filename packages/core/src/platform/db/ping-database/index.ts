import type { PrismaClient } from '../../../../generated/prisma/client.ts';
import { succeedsWithin } from '../../../shared/succeeds-within/index.ts';
import { queryWithStatementTimeout } from '../query-with-statement-timeout/index.ts';

/**
 * Shorter than DATABASE_CONNECT_TIMEOUT_MS: a blackholed host would otherwise hold GET /ready for the whole connect
 * timeout. The same value is the ping's server-side statement timeout, so a connection that stalls mid-query is
 * released by PostgreSQL instead of staying busy after the probe has answered.
 */
export const DATABASE_PING_TIMEOUT_MS = 1_500;

/** Whether PostgreSQL answers `SELECT 1` within DATABASE_PING_TIMEOUT_MS; never throws. */
export async function pingDatabase(prisma: PrismaClient): Promise<boolean> {
  return succeedsWithin(
    () => queryWithStatementTimeout(prisma, prisma.$queryRaw`SELECT 1`, DATABASE_PING_TIMEOUT_MS),
    DATABASE_PING_TIMEOUT_MS,
  );
}
