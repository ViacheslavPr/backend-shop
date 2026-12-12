import type { Product } from '../entities/product.entity.ts';
import type { ProductDto } from '@orders/contracts';

export function toProductDto(product: Product): ProductDto {
  return {
    id: product.id,
    name: product.name,
    priceMinor: product.priceMinor,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };
}
