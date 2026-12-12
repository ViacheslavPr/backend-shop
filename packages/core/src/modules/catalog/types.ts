import type { z } from 'zod';

export interface ReadThroughSpec<T> {
  readonly key: string;
  readonly schema: z.ZodType<T>;
  readonly ttlSeconds: number;
  readonly load: () => Promise<T>;
}

export type Decoded<T> = { readonly ok: true; readonly value: T } | { readonly ok: false };

export interface Snapshot {
  readonly generation: string;
  readonly entry: string | null;
}

export interface PendingWrite<T> {
  readonly generation: string;
  readonly value: T;
}

export interface CreateProductInput {
  readonly name: string;
  readonly priceMinor: number;
}

export interface GetProductInput {
  readonly productId: number;
}

export interface UpdateProductPriceInput {
  readonly productId: number;
  readonly priceMinor: number;
}
