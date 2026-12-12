import type { OrderStatus } from '../generated/prisma/client.ts';

export type SeedResult = {
  readonly users: { readonly anna: number; readonly boris: number };
  readonly products: { readonly keyboard: number; readonly mouse: number; readonly monitor: number };
  readonly orders: readonly [number, number, number];
};

export interface StoredProduct {
  readonly id: number;
  readonly priceMinor: number;
}

export interface SeededRefs {
  readonly users: Readonly<Record<UserKey, number>>;
  readonly products: Readonly<Record<ProductKey, StoredProduct>>;
}

export type UserKey = 'anna' | 'boris';
export type ProductKey = 'keyboard' | 'mouse' | 'monitor';

export interface UserSeed {
  readonly email: string;
  readonly name: string;
  /** Dev-only plaintext; seed stores only its argon2id hash. */
  readonly password: string;
}

export interface ProductSeed {
  readonly name: string;
  readonly priceMinor: number;
}

export interface StatusStep {
  readonly status: OrderStatus;
  readonly at: Date;
}

export interface OrderSeed {
  readonly user: UserKey;
  readonly idempotencyKey: string;
  readonly items: readonly { readonly product: ProductKey; readonly quantity: number }[];
  readonly statuses: readonly [StatusStep, ...StatusStep[]];
}
