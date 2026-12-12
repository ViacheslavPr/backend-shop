import { EVENT_TYPE } from '@orders/contracts';
import { NotFoundError } from '../../../../shared/errors/domain-errors/index.ts';
import { outboxRepository } from '../../../outbox/index.ts';
import { productRepository } from '../../repositories/product/index.ts';
import type { Product } from '../../entities/product/index.ts';
import type { CreateProductInput, GetProductInput, UpdateProductPriceInput } from '../../types.ts';
import type { Deps, Tx } from '../../../../platform/db/types.ts';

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

/** Inserts the product and records product.created atomically, so the worker can drop the cached list. */
export async function createProduct(deps: Deps, input: CreateProductInput): Promise<Product> {
  return deps.prisma.$transaction(async (tx) => createInTx(tx, input));
}

async function createInTx(tx: Tx, input: CreateProductInput): Promise<Product> {
  const product = await productRepository.create(tx, input);
  await outboxRepository.append(tx, EVENT_TYPE.productCreated, { productId: product.id });
  return product;
}

/** Changes the price and records product.price_changed atomically; an unchanged price writes nothing. */
export async function updateProductPrice(deps: Deps, input: UpdateProductPriceInput): Promise<Product> {
  return deps.prisma.$transaction(async (tx) => updatePriceInTx(tx, input));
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
