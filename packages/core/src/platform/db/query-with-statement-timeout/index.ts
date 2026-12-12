import type { Prisma, PrismaClient } from '../../../../generated/prisma/client.ts';

/**
 * Runs `query` in a transaction whose `statement_timeout` is `timeoutMs`, so PostgreSQL itself cancels it (57014)
 * and gives the connection back even when the client has stopped waiting. `set_config(…, true)` is `SET LOCAL`:
 * the setting ends with the transaction and never stays on the pooled connection. `SET` takes no bind parameters;
 * `set_config` does.
 */
export async function queryWithStatementTimeout<T>(
  prisma: PrismaClient,
  query: Prisma.PrismaPromise<T>,
  timeoutMs: number,
): Promise<T> {
  const [, result] = await prisma.$transaction([
    prisma.$queryRaw`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`,
    query,
  ]);
  return result;
}
