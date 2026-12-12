import { z } from 'zod';
import { Int4, IsoDateTime } from '../shared/limits/index.ts';

export const MAX_PRODUCT_NAME_LENGTH = 200;

export const ProductDto = z.object({
  id: z.int(),
  name: z.string(),
  priceMinor: z.int(),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type ProductDto = z.infer<typeof ProductDto>;

export const CreateProductRequest = z.object({
  name: z.string().min(1).max(MAX_PRODUCT_NAME_LENGTH),
  priceMinor: Int4,
});
export type CreateProductRequest = z.infer<typeof CreateProductRequest>;

export const UpdateProductPriceRequest = z.object({ priceMinor: Int4 });
export type UpdateProductPriceRequest = z.infer<typeof UpdateProductPriceRequest>;
