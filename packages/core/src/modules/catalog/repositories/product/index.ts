import type { Product } from '../../entities/product/index.ts';
import type { CreateProductInput } from '../../types.ts';
import type { Tx } from '../../../../platform/db/types.ts';

/** The products table. Every method runs on the client it is given: `deps.prisma` or the service's `tx`. */
export const productRepository = {
  async findAll(db: Tx): Promise<readonly Product[]> {
    return db.product.findMany({ orderBy: { id: 'asc' } });
  },

  async findById(db: Tx, productId: number): Promise<Product | null> {
    return db.product.findUnique({ where: { id: productId } });
  },

  /** Current price of each product that exists, by id; missing ids are simply absent from the map. */
  async findPrices(db: Tx, productIds: readonly number[]): Promise<ReadonlyMap<number, number>> {
    const products = await db.product.findMany({
      where: { id: { in: [...productIds] } },
      select: { id: true, priceMinor: true },
    });
    return new Map(products.map(({ id, priceMinor }) => [id, priceMinor]));
  },

  async create(db: Tx, input: CreateProductInput): Promise<Product> {
    return db.product.create({ data: { name: input.name, priceMinor: input.priceMinor } });
  },

  // Concurrent price changes of one product must serialize so each event's oldPriceMinor is the previous newPriceMinor.
  // NO KEY UPDATE (the key is not changed) does not conflict with the FOR KEY SHARE of order_items FK checks,
  // so createOrder on this product is not blocked.
  async lockForPriceChange(tx: Tx, productId: number): Promise<void> {
    await tx.$queryRaw`SELECT id FROM products WHERE id = ${productId} FOR NO KEY UPDATE`;
  },

  async updatePrice(tx: Tx, productId: number, priceMinor: number): Promise<Product> {
    return tx.product.update({ where: { id: productId }, data: { priceMinor } });
  },
};
