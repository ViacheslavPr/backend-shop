import { OrderStatus } from '../../generated/prisma/client.ts';
import type { OrderSeed, ProductKey, ProductSeed, UserKey, UserSeed } from '../types.ts';

export const USERS: Readonly<Record<UserKey, UserSeed>> = {
  anna: { email: 'anna@example.com', name: 'Анна', password: 'anna-dev-password' },
  boris: { email: 'boris@example.com', name: 'Борис', password: 'boris-dev-password' },
};

/** Initial prices: order items snapshot these, then the mouse price changes. */
export const PRODUCTS: Readonly<Record<ProductKey, ProductSeed>> = {
  keyboard: { name: 'Клавиатура', priceMinor: 499000 },
  mouse: { name: 'Мышь', priceMinor: 199000 },
  monitor: { name: 'Монитор', priceMinor: 2499000 },
};

export const MOUSE_PRICE_AFTER_ORDERS_MINOR = 249000;

export const SHIPPED_ORDER: OrderSeed = {
  user: 'anna',
  idempotencyKey: 'seed-order-1',
  items: [
    { product: 'keyboard', quantity: 1 },
    { product: 'mouse', quantity: 2 },
  ],
  statuses: [
    { status: OrderStatus.CREATED, at: new Date('2026-12-01T10:00:00.000Z') },
    { status: OrderStatus.CONFIRMED, at: new Date('2026-12-01T12:00:00.000Z') },
    { status: OrderStatus.SHIPPED, at: new Date('2026-12-02T09:00:00.000Z') },
  ],
};

export const CREATED_ORDER: OrderSeed = {
  user: 'anna',
  idempotencyKey: 'seed-order-2',
  items: [{ product: 'monitor', quantity: 1 }],
  statuses: [{ status: OrderStatus.CREATED, at: new Date('2026-12-05T15:00:00.000Z') }],
};

export const CONFIRMED_ORDER: OrderSeed = {
  user: 'boris',
  idempotencyKey: 'seed-order-3',
  items: [
    { product: 'mouse', quantity: 1 },
    { product: 'monitor', quantity: 2 },
  ],
  statuses: [
    { status: OrderStatus.CREATED, at: new Date('2026-12-03T11:00:00.000Z') },
    { status: OrderStatus.CONFIRMED, at: new Date('2026-12-03T14:00:00.000Z') },
  ],
};
