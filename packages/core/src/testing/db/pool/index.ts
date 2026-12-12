import type { PrismaClient } from '../../../../generated/prisma/client.ts';
import { deferred } from '../../deferred/index.ts';
import { TEST_TX_TIMEOUT_MS, TEST_WAIT_MS } from '../../timeouts/index.ts';

/** The connections PrismaPg's pool holds (pg's default): this many open transactions leave no slot for the next query. */
export const POOL_SIZE = 10;

/** Holds every pooled connection in an open transaction until `released`; resolves once all of them are open. */
export async function fillPool(prisma: PrismaClient, released: Promise<void>): Promise<Promise<void>[]> {
  const opened: Promise<void>[] = [];
  const holders = Array.from({ length: POOL_SIZE }, async () => {
    const { promise, resolve } = deferred();
    opened.push(promise);
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1`;
        resolve();
        await released;
      },
      { maxWait: TEST_WAIT_MS, timeout: TEST_TX_TIMEOUT_MS },
    );
  });
  await Promise.all(opened);
  return holders;
}
