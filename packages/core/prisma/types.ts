import type { OrderStatus, Prisma } from '../generated/prisma/client.ts';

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

export type Transaction = Prisma.TransactionClient;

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

/**
 * What a rejected Prisma operation reports, normalised for exact assertions.
 *
 * Prisma 7.10 with @prisma/adapter-pg puts the driver error into
 * `PrismaClientKnownRequestError.meta.driverAdapterError` (a DriverAdapterError whose `cause` holds
 * `kind`, `originalCode` (SQLSTATE), `originalMessage` and, for unique/FK/restrict violations,
 * `constraint.index` = PostgreSQL constraint name). There is no `meta.target` in adapter mode.
 */
export interface DbErrorInfo {
  readonly prismaCode: string;
  readonly kind: string | undefined;
  readonly pgCode: string | undefined;
  readonly constraint: string | undefined;
  readonly pgMessage: string | undefined;
}
