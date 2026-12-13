import { z } from 'zod';

export const OrderStatus = z.enum(['CREATED', 'CONFIRMED', 'SHIPPED']).meta({
  id: 'OrderStatus',
  description: 'Order lifecycle: CREATED -> CONFIRMED -> SHIPPED.',
  examples: ['CONFIRMED'],
});
export type OrderStatus = z.infer<typeof OrderStatus>;
