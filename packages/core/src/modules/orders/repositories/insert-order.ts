import { NotFoundError, UnknownProductsError } from '../../../shared/errors/domain-errors.ts';
import { appendOutboxEvent } from '../../outbox/repositories/append-outbox-event.ts';
import { getExistingOrder } from './order-reader.ts';
import type { CanonicalOrderRequest, Order, OrderItem, OrderItemRequest } from '../../types.ts';
import type { Tx } from '../../../platform/db/types.ts';

/** Inside the caller's transaction: order, items at current prices, history null → CREATED and order.created. */
export async function insertOrder(tx: Tx, request: CanonicalOrderRequest): Promise<Order> {
  await assertUserExists(tx, request.userId);
  const items = await priceItems(tx, request.items);
  const { id } = await tx.order.create({
    data: {
      userId: request.userId,
      idempotencyKey: request.idempotencyKey,
      requestHash: request.requestHash,
      items: { create: [...items] },
      statusHistory: { create: { fromStatus: null, toStatus: 'CREATED' } },
    },
    select: { id: true },
  });
  const order = await getExistingOrder(tx, id);
  const { userId, totalMinor } = order;
  await appendOutboxEvent(tx, 'order.created', { orderId: id, userId, totalMinor, items: [...order.items] });
  return order;
}

async function assertUserExists(tx: Tx, userId: number): Promise<void> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (user === null) {
    throw new NotFoundError('user');
  }
}

/** Snapshots each product's current price; every missing product id is reported at once (input order: ascending). */
async function priceItems(tx: Tx, items: readonly OrderItemRequest[]): Promise<readonly OrderItem[]> {
  const products = await tx.product.findMany({
    where: { id: { in: items.map(({ productId }) => productId) } },
    select: { id: true, priceMinor: true },
  });
  const prices = new Map(products.map(({ id, priceMinor }) => [id, priceMinor]));
  const missingIds = items.map(({ productId }) => productId).filter((productId) => !prices.has(productId));
  if (missingIds.length > 0) {
    throw new UnknownProductsError(missingIds);
  }
  return items.flatMap((item) => withPrice(item, prices.get(item.productId)));
}

function withPrice(item: OrderItemRequest, unitPriceMinor: number | undefined): readonly OrderItem[] {
  return unitPriceMinor === undefined ? [] : [{ ...item, unitPriceMinor }];
}
