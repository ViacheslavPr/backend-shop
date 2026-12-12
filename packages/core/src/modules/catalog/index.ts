// Public API of the catalog module; other modules import only this file.
export { createProduct, getProduct, listProducts, updateProductPrice } from './services/catalog.service.ts';
export { productRepository } from './repositories/product.repository.ts';
export type { Product } from './entities/product.entity.ts';
export type { CreateProductInput, GetProductInput, UpdateProductPriceInput } from './types.ts';
