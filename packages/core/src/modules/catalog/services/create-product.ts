import type { CreateProductInput, Deps, Product } from '../../types.ts';


export async function createProduct(deps: Deps, input: CreateProductInput): Promise<Product> {
  return deps.prisma.product.create({ data: { name: input.name, priceMinor: input.priceMinor } });
}
