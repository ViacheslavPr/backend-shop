import { EVENT_TYPE } from '@orders/contracts';
import { isUniqueViolation } from '../../../../platform/db/db-errors/index.ts';
import { IdempotencyConflictError, NotFoundError } from '../../../../shared/errors/domain-errors/index.ts';
import { outboxRepository } from '../../../outbox/index.ts';
import { computeProductRequestHash } from '../../entities/product-request-hash/index.ts';
import { productRepository } from '../../repositories/product/index.ts';
import type { Product } from '../../entities/product/index.ts';
import type {
  CreateProductInput,
  CreateProductResult,
  GetProductInput,
  KeyedProductRequest,
  UpdateProductPriceInput,
} from '../../types.ts';
import type { Deps, Tx } from '../../../../platform/db/types.ts';
import { timedOperation } from '../../../../platform/logger/timed-operation/index.ts';
import type { LogDeps } from '../../../../platform/logger/types.ts';

export async function listProducts(deps: Deps): Promise<readonly Product[]> {
  return productRepository.findAll(deps.prisma);
}

export async function getProduct(deps: Deps, input: GetProductInput): Promise<Product> {
  const product = await productRepository.findById(deps.prisma, input.productId);
  if (product === null) {
    throw new NotFoundError('product');
  }
  return product;
}

/**
 * Inserts the product and records product.created atomically, so the worker can drop the cached list. With an
 * idempotency key the product is created once per key: the same request again → the stored product with
 * `replayed: true`; a different request under the key → IdempotencyConflictError. Without a key every call creates.
 */
export async function createProduct(deps: Deps, input: CreateProductInput): Promise<CreateProductResult> {
  const { idempotencyKey } = input;
  if (idempotencyKey === undefined) {
    return { product: await deps.prisma.$transaction(async (tx) => createInTx(tx, input)), replayed: false };
  }
  const { name, priceMinor } = input;
  const request = { name, priceMinor, idempotencyKey, requestHash: computeProductRequestHash(input) };
  try {
    return await deps.prisma.$transaction(async (tx) => createOrReplayInTx(tx, request));
  } catch (error: unknown) {
    return replayAfterLostRace(deps, request, error);
  }
}

async function createInTx(tx: Tx, input: CreateProductInput | KeyedProductRequest): Promise<Product> {
  const product = await productRepository.create(tx, input);
  await outboxRepository.append(tx, EVENT_TYPE.productCreated, { productId: product.id });
  return product;
}

async function createOrReplayInTx(tx: Tx, request: KeyedProductRequest): Promise<CreateProductResult> {
  const replayed = await findReplayedProduct(tx, request);
  if (replayed !== null) {
    return { product: replayed, replayed: true };
  }
  return { product: await createInTx(tx, request), replayed: false };
}

// A concurrent request with the same key committed first: UNIQUE(idempotency_key) aborted our transaction, so the
// winner's product is read in a fresh query and judged by the same replay rule.
async function replayAfterLostRace(
  deps: Deps,
  request: KeyedProductRequest,
  error: unknown,
): Promise<CreateProductResult> {
  if (!isUniqueViolation(error)) {
    throw error;
  }
  const replayed = await findReplayedProduct(deps.prisma, request);
  if (replayed === null) {
    throw error;
  }
  return { product: replayed, replayed: true };
}

/** The product stored under the key, re-read as it is now, or null if the key is unused; another request → conflict. */
async function findReplayedProduct(db: Tx, request: KeyedProductRequest): Promise<Product | null> {
  const stored = await productRepository.findByIdempotencyKey(db, request.idempotencyKey);
  if (stored === null) {
    return null;
  }
  if (stored.requestHash !== request.requestHash) {
    throw new IdempotencyConflictError();
  }
  return productRepository.findById(db, stored.id);
}

/** Changes the price and records product.price_changed atomically; an unchanged price writes nothing. */
export async function updateProductPrice(deps: Deps & LogDeps, input: UpdateProductPriceInput): Promise<Product> {
  const fields = { operation: 'product.price_change', productId: input.productId };
  return timedOperation(deps.logger, fields, async () =>
    deps.prisma.$transaction(async (tx) => updatePriceInTx(tx, input)),
  );
}

async function updatePriceInTx(tx: Tx, input: UpdateProductPriceInput): Promise<Product> {
  await productRepository.lockForPriceChange(tx, input.productId);
  const current = await productRepository.findById(tx, input.productId);
  if (current === null) {
    throw new NotFoundError('product');
  }
  // Skipping the UPDATE keeps @updatedAt untouched when nothing changes.
  if (current.priceMinor === input.priceMinor) {
    return current;
  }
  const updated = await productRepository.updatePrice(tx, current.id, input.priceMinor);
  await outboxRepository.append(tx, EVENT_TYPE.productPriceChanged, {
    productId: current.id,
    oldPriceMinor: current.priceMinor,
    newPriceMinor: updated.priceMinor,
  });
  return updated;
}
