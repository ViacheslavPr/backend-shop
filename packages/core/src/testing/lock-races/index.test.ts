import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { testPrisma, truncateAll } from '../db/truncate/index.ts';
import { productRows, seedProducts, SEEDED_AT } from '../domain-helpers/index.ts';
import { raceBehindRowLock, raceBehindUncommittedOrder } from './index.ts';
import { insertUser, ANNA } from '../users/index.ts';
import { IDEMPOTENCY_KEY, orderRows } from '../order-helpers/index.ts';

// The race helpers open the gate only once every contender is blocked behind it, then hand back how each
// contender settled. The callers' races (orders, refresh tokens, users) rely on both halves.

const PRODUCT = { id: 1, name: 'Keyboard', priceMinor: 4_990 } as const;
const RAISED = { id: PRODUCT.id, priceMinor: PRODUCT.priceMinor + 1 } as const;

beforeEach(async () => {
  await truncateAll();
  await seedProducts([PRODUCT]);
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

function raisePrice(): Promise<{ readonly id: number; readonly priceMinor: number }> {
  return testPrisma.product.update({
    where: { id: PRODUCT.id },
    data: { priceMinor: RAISED.priceMinor },
    select: { id: true, priceMinor: true },
  });
}

describe('raceBehindRowLock', () => {
  it('returns the value of a contender that waited on the row lock and wrote after the gate committed', async () => {
    // Act
    const values = await raceBehindRowLock(PRODUCT.id, 1, () => [raisePrice()]);

    // Assert
    expect(values).toEqual([RAISED]);
    expect(await productRows()).toEqual([
      { ...PRODUCT, priceMinor: RAISED.priceMinor, createdAt: SEEDED_AT, updatedAt: expect.any(Date) },
    ]);
  });

  it('fails with the rejection as its cause when a contender rejects after waiting behind the gate', async () => {
    // Arrange
    const reason = new Error('contender failed after its write');

    // Act
    const raced = raceBehindRowLock(PRODUCT.id, 1, () => [
      (async () => {
        await raisePrice();
        throw reason;
      })(),
    ]);

    // Assert
    await expect(raced).rejects.toThrow(new Error('A raced contender was rejected'));
    await expect(raced).rejects.toMatchObject({ cause: reason });
    expect(await productRows()).toEqual([
      { ...PRODUCT, priceMinor: RAISED.priceMinor, createdAt: SEEDED_AT, updatedAt: expect.any(Date) },
    ]);
  });

  it('fails without waiting for the gate when a contender settles before it is blocked', async () => {
    // Act
    const raced = raceBehindRowLock(PRODUCT.id, 1, () => [Promise.resolve(RAISED)]);

    // Assert
    await expect(raced).rejects.toThrow(new Error('1 of 1 contenders settled before 1 were blocked behind the gate'));
    expect(await productRows()).toEqual([{ ...PRODUCT, createdAt: SEEDED_AT, updatedAt: SEEDED_AT }]);
  });
});

describe('raceBehindUncommittedOrder', () => {
  it("'rollback' removes the gate's order, so the contender's own insert of the same key goes through", async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.name);
    const order = { userId, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'gate-hash' };

    // Act
    const results = await raceBehindUncommittedOrder(order, 'rollback', 1, () => [
      testPrisma.order.create({ data: { ...order, requestHash: 'contender-hash' }, select: { requestHash: true } }),
    ]);

    // Assert
    expect(results).toEqual([{ status: 'fulfilled', value: { requestHash: 'contender-hash' } }]);
    expect((await orderRows()).map((row) => row.requestHash)).toEqual(['contender-hash']);
  });

  it("'commit' keeps the gate's order, so the contender's insert of the same key hits the unique index", async () => {
    // Arrange
    const userId = await insertUser(ANNA.email, ANNA.name);
    const order = { userId, idempotencyKey: IDEMPOTENCY_KEY, requestHash: 'gate-hash' };

    // Act
    const results = await raceBehindUncommittedOrder(order, 'commit', 1, () => [
      testPrisma.order.create({ data: { ...order, requestHash: 'contender-hash' }, select: { requestHash: true } }),
    ]);

    // Assert
    expect(results).toEqual([{ status: 'rejected', reason: expect.objectContaining({ code: 'P2002' }) }]);
    expect((await orderRows()).map((row) => row.requestHash)).toEqual(['gate-hash']);
  });
});
