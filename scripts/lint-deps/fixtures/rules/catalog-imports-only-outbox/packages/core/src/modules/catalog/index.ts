import { billing } from '../billing/index.ts';
import { orders } from '../orders/index.ts';
import { outbox } from '../outbox/index.ts';
export const catalog = [billing, orders, outbox];
