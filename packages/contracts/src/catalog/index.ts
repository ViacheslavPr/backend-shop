import { z } from 'zod';
import { Int4, IsoDateTime } from '../shared/limits/index.ts';
import { PLAIN_TEXT_RULE, plainText } from '../shared/text/index.ts';

export const MAX_PRODUCT_NAME_LENGTH = 200;

export const ProductDto = z
  .object({
    id: z.int(),
    name: z.string(),
    priceMinor: z.int(),
    createdAt: IsoDateTime,
    updatedAt: IsoDateTime,
  })
  .meta({
    id: 'ProductDto',
    description: 'A catalog product; prices are integer minor units (kopecks).',
    examples: [
      {
        id: 1,
        name: 'Mechanical keyboard',
        priceMinor: 1299000,
        createdAt: '2026-12-01T09:00:00.000Z',
        updatedAt: '2026-12-10T12:30:00.000Z',
      },
    ],
  });
export type ProductDto = z.infer<typeof ProductDto>;

export const CreateProductRequest = z
  .object({
    name: z
      .string()
      .check(plainText)
      .min(1)
      .max(MAX_PRODUCT_NAME_LENGTH)
      .meta({ description: `Plain text: ${PLAIN_TEXT_RULE}.` }),
    priceMinor: Int4,
  })
  .meta({
    id: 'CreateProductRequest',
    description: 'A new catalog product; the price is in integer minor units (kopecks).',
    examples: [{ name: 'Mechanical keyboard', priceMinor: 1299000 }],
  });
export type CreateProductRequest = z.infer<typeof CreateProductRequest>;

export const UpdateProductPriceRequest = z.object({ priceMinor: Int4 }).meta({
  id: 'UpdateProductPriceRequest',
  description: 'The new price in integer minor units (kopecks).',
  examples: [{ priceMinor: 1199000 }],
});
export type UpdateProductPriceRequest = z.infer<typeof UpdateProductPriceRequest>;
