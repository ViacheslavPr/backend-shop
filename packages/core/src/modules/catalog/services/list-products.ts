import type { Product } from '../../types.ts';
import type { Deps } from '../../../platform/db/types.ts';


export async function listProducts(deps: Deps): Promise<readonly Product[]> {
  return deps.prisma.product.findMany({ orderBy: { id: 'asc' } });
}
