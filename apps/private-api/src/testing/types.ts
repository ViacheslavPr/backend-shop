import type { OrderStatus } from '@orders/contracts';

/** One status-history row of a fixture order. */
export interface FixtureHistoryStep {
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
  readonly changedAt: Date;
}

/** An order a private-api test writes straight to the DB (see insertOrder): one line, explicit history. */
export interface PrivateOrderFixture {
  readonly userId: number;
  readonly productId: number;
  readonly status: OrderStatus;
  readonly createdAt: Date;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly history: readonly FixtureHistoryStep[];
}
