import { z } from 'zod';

export const OrderStatus = z.enum(['CREATED', 'CONFIRMED', 'SHIPPED']);
export type OrderStatus = z.infer<typeof OrderStatus>;
