import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { testPrisma, testServiceDeps, toDbErrorInfo, truncateAll } from '@orders/core/testing';
import { NotFoundError, createOrder } from '../../../../../index.ts';
import { productRows, seedProducts } from '../../../../../testing/domain-helpers/index.ts';
import { rejectionReason } from '../../../../../testing/settlements/index.ts';
import { raceBehindProductDeletion, raceBehindUserDeletion } from '../../../../../testing/deletion-race/index.ts';
import { IDEMPOTENCY_KEY, dbState } from '../../../../../testing/order-helpers/index.ts';
import { ANNA, insertUser } from '../../../../../testing/users/index.ts';

// The user (or a product) passes createOrder's existence checks, then is deleted and committed before the order INSERT's
// foreign-key check reads it. The gate holds the row FOR UPDATE, so the INSERT is blocked in that check (FOR KEY SHARE)
// until the gate has deleted the row: the race is forced, not hoped for.

const deps = testServiceDeps;
const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

async function userIds(): Promise<number[]> {
  return (await testPrisma.user.findMany({ select: { id: true } })).map(({ id }) => id);
}

describe('createOrder: a row deleted between the existence check and the order INSERT', () => {
  it('the user deleted meanwhile → NotFoundError("user") (a 401 in public-api, not a 500), nothing written', async () => {
    // Arrange
    await seedProducts([KEYBOARD]);
    const anna = await insertUser(ANNA.email, ANNA.name);
    const before = await dbState();

    // Act
    const [outcome] = await raceBehindUserDeletion(anna, async () =>
      createOrder(deps, {
        userId: anna,
        idempotencyKey: IDEMPOTENCY_KEY,
        items: [{ productId: KEYBOARD.id, quantity: 1 }],
      }),
    );

    // Assert
    const error = rejectionReason(outcome);
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error).toMatchObject({ code: 'NOT_FOUND', entity: 'user', message: 'user not found' });
    expect(await dbState()).toEqual(before);
    expect(await userIds()).toEqual([]);
  });

  it('a product deleted meanwhile is not mistaken for the user: its foreign-key error passes through, nothing written', async () => {
    // Arrange
    await seedProducts([KEYBOARD]);
    const anna = await insertUser(ANNA.email, ANNA.name);
    const before = await dbState();

    // Act
    const [outcome] = await raceBehindProductDeletion(KEYBOARD.id, async () =>
      createOrder(deps, {
        userId: anna,
        idempotencyKey: IDEMPOTENCY_KEY,
        items: [{ productId: KEYBOARD.id, quantity: 1 }],
      }),
    );

    // Assert
    const error = rejectionReason(outcome);
    expect(toDbErrorInfo(error)).toEqual({
      prismaCode: 'P2003',
      kind: 'ForeignKeyConstraintViolation',
      pgCode: '23503',
      constraint: 'order_items_product_id_fkey',
      pgMessage:
        'insert or update on table "order_items" violates foreign key constraint "order_items_product_id_fkey"',
    });
    expect(await dbState()).toEqual({ ...before, products: [] });
    expect(await productRows()).toEqual([]);
    expect(await userIds()).toEqual([anna]);
  });
});
