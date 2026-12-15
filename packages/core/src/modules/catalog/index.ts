// Public API of the catalog module; other modules import only this file.
import { productRepository } from './repositories/product/index.ts';
export { createProduct, getProduct, listProducts, updateProductPrice } from './services/catalog/index.ts';
export { CACHE_UNAVAILABLE_MESSAGE } from './cache/cache-unavailable/index.ts';

/** Read-only price lookup for orders; writes to products stay behind catalog.service (cache invalidation). */
export const findProductPrices: typeof productRepository.findPrices = (db, productIds) =>
  productRepository.findPrices(db, productIds);
export type { Product } from './entities/product/index.ts';
export type { CreateProductInput, CreateProductResult, GetProductInput, UpdateProductPriceInput } from './types.ts';
