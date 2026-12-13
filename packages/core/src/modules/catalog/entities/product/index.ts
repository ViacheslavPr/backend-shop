/** What a create-product request asks for: the fields its idempotency hash covers. */
export interface ProductRequestFields {
  readonly name: string;
  readonly priceMinor: number;
}

export interface Product {
  readonly id: number;
  readonly name: string;
  readonly priceMinor: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
