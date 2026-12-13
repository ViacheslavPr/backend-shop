import type { z } from 'zod';
import type { Product } from './entities/product/index.ts';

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

/** What a create-product request asks for: the fields its idempotency hash covers. */
export interface ProductRequestFields {
  readonly name: string;
  readonly priceMinor: number;
}

export interface CreateProductInput {
  readonly name: string;
  readonly priceMinor: number;
  /** Idempotency-Key of the request, if it sent one: the same key and request again replays the stored product. */
  readonly idempotencyKey?: string;
}

/** The created product, or with `replayed: true` the one an earlier request with the same key created. */
export interface CreateProductResult {
  readonly product: Product;
  readonly replayed: boolean;
}

/** A keyed create-product request with its canonical hash, as the service and repository pass it around. */
export interface KeyedProductRequest extends ProductRequestFields {
  readonly idempotencyKey: string;
  readonly requestHash: string;
}

/** The key's stored product id and the hash of the request that created it. */
export interface StoredProductKey {
  readonly id: number;
  readonly requestHash: string | null;
}

export interface GetProductInput {
  readonly productId: number;
}

export interface UpdateProductPriceInput {
  readonly productId: number;
  readonly priceMinor: number;
}
