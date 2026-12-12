import { NotFoundError } from '../../../shared/errors/domain-errors.ts';
import type { GetProductInput, Product } from '../../types.ts';
import type { Deps } from '../../../platform/db/types.ts';

export async function getProduct(deps: Deps, input: GetProductInput): Promise<Product> {
  const product = await deps.prisma.product.findUnique({ where: { id: input.productId } });
  if (product === null) {
    throw new NotFoundError('product');
  }
  return product;
}
