import type { Deps, Product } from '../../types.ts';


export async function listProducts(deps: Deps): Promise<readonly Product[]> {
  return deps.prisma.product.findMany({ orderBy: { id: 'asc' } });
}
