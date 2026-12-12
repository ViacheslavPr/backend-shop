import type { ProductDto } from '@orders/contracts';

export function productFixture(id: number, priceMinor: number): ProductDto {
  return {
    id,
    name: `Product ${id}`,
    priceMinor,
    createdAt: '2026-12-09T10:00:00.000Z',
    updatedAt: '2026-12-09T11:00:00.000Z',
  };
}
