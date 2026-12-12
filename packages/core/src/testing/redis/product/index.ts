import type { ProductDto } from '@orders/contracts';
import { MS_PER_HOUR } from '../../../shared/time/index.ts';
import { TEST_NOW } from '../../test-now/index.ts';

export function productFixture(id: number, priceMinor: number): ProductDto {
  return {
    id,
    name: `Product ${id}`,
    priceMinor,
    createdAt: TEST_NOW.toISOString(),
    updatedAt: new Date(TEST_NOW.getTime() + MS_PER_HOUR).toISOString(),
  };
}
