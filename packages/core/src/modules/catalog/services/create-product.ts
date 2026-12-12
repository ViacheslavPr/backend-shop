import type { CreateProductInput, Product } from '../../types.ts';
import type { Deps } from '../../../platform/db/types.ts';


export async function createProduct(deps: Deps, input: CreateProductInput): Promise<Product> {
  return deps.prisma.product.create({ data: { name: input.name, priceMinor: input.priceMinor } });
}
