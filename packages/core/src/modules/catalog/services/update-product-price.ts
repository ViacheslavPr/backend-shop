import { NotFoundError } from '../../../shared/errors/domain-errors.ts';
import { appendOutboxEvent } from '../../outbox/repositories/append-outbox-event.ts';
import type { Product, UpdateProductPriceInput } from '../../types.ts';
import type { Deps, Tx } from '../../../platform/db/types.ts';

/** Changes the price and records product.price_changed atomically; an unchanged price writes nothing. */
export async function updateProductPrice(deps: Deps, input: UpdateProductPriceInput): Promise<Product> {
  return deps.prisma.$transaction(async (tx) => updatePriceInTx(tx, input));
}

// Concurrent price changes of one product must serialize so each event's oldPriceMinor is the previous newPriceMinor.
// NO KEY UPDATE (the key is not changed) does not conflict with the FOR KEY SHARE of order_items FK checks,
// so createOrder on this product is not blocked.
async function lockProductRow(tx: Tx, productId: number): Promise<void> {
  await tx.$queryRaw`SELECT id FROM products WHERE id = ${productId} FOR NO KEY UPDATE`;
}

async function updatePriceInTx(tx: Tx, input: UpdateProductPriceInput): Promise<Product> {
  await lockProductRow(tx, input.productId);
  const current = await tx.product.findUnique({ where: { id: input.productId } });
  if (current === null) {
    throw new NotFoundError('product');
  }
  // Skipping the UPDATE keeps @updatedAt untouched when nothing changes.
  if (current.priceMinor === input.priceMinor) {
    return current;
  }
  const updated = await tx.product.update({ where: { id: current.id }, data: { priceMinor: input.priceMinor } });
  await appendOutboxEvent(tx, 'product.price_changed', {
    productId: current.id,
    oldPriceMinor: current.priceMinor,
    newPriceMinor: updated.priceMinor,
  });
  return updated;
}
