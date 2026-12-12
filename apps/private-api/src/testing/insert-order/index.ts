import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@orders/core';
import type { PrivateOrderFixture } from '../types.ts';

/**
 * Writes one order straight to the DB, bypassing the create path (which lives in public-api): one line of
 * `productId`, the given status and history. Idempotency key and request hash are unique per call.
 */
export async function insertOrder(prisma: PrismaClient, order: PrivateOrderFixture): Promise<number> {
  const key = randomUUID();
  const created = await prisma.order.create({
    data: {
      userId: order.userId,
      idempotencyKey: key,
      requestHash: key,
      status: order.status,
      createdAt: order.createdAt,
      items: { create: [{ productId: order.productId, quantity: order.quantity, unitPriceMinor: order.unitPriceMinor }] },
      statusHistory: { create: [...order.history] },
    },
    select: { id: true },
  });
  return created.id;
}
