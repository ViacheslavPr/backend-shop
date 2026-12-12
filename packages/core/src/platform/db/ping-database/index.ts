import type { PrismaClient } from '../../../../generated/prisma/client.ts';
import { succeedsWithin } from '../../../shared/succeeds-within/index.ts';

/**
 * Shorter than DATABASE_CONNECT_TIMEOUT_MS: a blackholed host would otherwise hold GET /ready for the whole connect
 * timeout, and a query on an open connection that stops answering has no timeout at all.
 */
export const DATABASE_PING_TIMEOUT_MS = 1_500;

/** Whether PostgreSQL answers `SELECT 1` within DATABASE_PING_TIMEOUT_MS; never throws. */
export async function pingDatabase(prisma: PrismaClient): Promise<boolean> {
  return succeedsWithin(() => prisma.$queryRaw`SELECT 1`, DATABASE_PING_TIMEOUT_MS);
}
