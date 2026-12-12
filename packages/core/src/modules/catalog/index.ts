// Public API of the catalog module; other modules import only this file.
import { productRepository } from './repositories/product.repository.ts';
export { createProduct, getProduct, listProducts, updateProductPrice } from './services/catalog.service.ts';

/** Read-only price lookup for orders; writes to products stay behind catalog.service (cache invalidation). */
export const findProductPrices = productRepository.findPrices;
export type { Product } from './entities/product.entity.ts';
export type { CreateProductInput, GetProductInput, UpdateProductPriceInput } from './types.ts';
