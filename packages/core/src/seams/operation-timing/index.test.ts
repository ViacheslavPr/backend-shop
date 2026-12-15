import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { LEVEL_DEBUG, loggedServiceDeps, rejectionOf, testPrisma, truncateAll } from '@orders/core/testing';
import {
  InvalidRefreshTokenError,
  NotFoundError,
  REQUEST_ID_LOG_KEY,
  changeOrderStatus,
  createOrder,
  issueRefreshToken,
  rotateRefreshToken,
  runWithLogContext,
  updateProductPrice,
} from '../../index.ts';
import { OPERATION_FINISHED_MESSAGE, OPERATION_STARTED_MESSAGE } from '../../platform/logger/timed-operation/index.ts';
import { seedProducts } from '../../testing/domain-helpers/index.ts';
import { IDEMPOTENCY_KEY } from '../../testing/order-helpers/index.ts';
import { ANNA, insertUser } from '../../testing/users/index.ts';

// Seam: the long business operations (order creation, status change, refresh-token rotation, price change) write a
// debug start line and a debug finish line with outcome and durationMs, inside the caller's request context.

const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;
const NOW = new Date('2026-12-15T10:00:00.000Z');
const MISSING_ID = 999_999;

function expectTimedLines(lines: readonly unknown[], fields: object, outcome: 'success' | 'failure'): void {
  expect(lines).toEqual([
    {
      level: LEVEL_DEBUG,
      time: expect.any(String),
      service: 'core-test',
      [REQUEST_ID_LOG_KEY]: 'req-timed',
      ...fields,
      msg: OPERATION_STARTED_MESSAGE,
    },
    {
      level: LEVEL_DEBUG,
      time: expect.any(String),
      service: 'core-test',
      [REQUEST_ID_LOG_KEY]: 'req-timed',
      ...fields,
      outcome,
      durationMs: expect.any(Number),
      msg: OPERATION_FINISHED_MESSAGE,
    },
  ]);
}

function inRequest<T>(run: () => Promise<T>): Promise<T> {
  return runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'req-timed' }, run);
}

let anna = 0;

beforeEach(async () => {
  await truncateAll();
  await seedProducts([KEYBOARD]);
  anna = await insertUser(ANNA.email, ANNA.name);
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('start and finish lines of the long operations', () => {
  it('createOrder: order.create with the userId, success', async () => {
    const deps = loggedServiceDeps();

    await inRequest(async () =>
      createOrder(deps, {
        userId: anna,
        idempotencyKey: IDEMPOTENCY_KEY,
        items: [{ productId: KEYBOARD.id, quantity: 1 }],
      }),
    );

    expectTimedLines(deps.operationLines(), { operation: 'order.create', userId: anna }, 'success');
  });

  it('createOrder: an unknown product ends with outcome failure and the error is rethrown', async () => {
    const deps = loggedServiceDeps();

    const error = await rejectionOf(
      inRequest(async () =>
        createOrder(deps, {
          userId: anna,
          idempotencyKey: IDEMPOTENCY_KEY,
          items: [{ productId: MISSING_ID, quantity: 1 }],
        }),
      ),
    );

    expect(error).toHaveProperty('code', 'UNKNOWN_PRODUCTS');
    expectTimedLines(deps.operationLines(), { operation: 'order.create', userId: anna }, 'failure');
  });

  it('changeOrderStatus: order.status_change with orderId and toStatus, success and failure', async () => {
    const { order } = await createOrder(loggedServiceDeps(), {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [{ productId: KEYBOARD.id, quantity: 1 }],
    });
    const deps = loggedServiceDeps();
    const failing = loggedServiceDeps();

    await inRequest(async () => changeOrderStatus(deps, { orderId: order.id, toStatus: 'CONFIRMED' }));
    const error = await rejectionOf(
      inRequest(async () => changeOrderStatus(failing, { orderId: MISSING_ID, toStatus: 'CONFIRMED' })),
    );

    expectTimedLines(
      deps.operationLines(),
      { operation: 'order.status_change', orderId: order.id, toStatus: 'CONFIRMED' },
      'success',
    );
    expect(error).toBeInstanceOf(NotFoundError);
    expectTimedLines(
      failing.operationLines(),
      { operation: 'order.status_change', orderId: MISSING_ID, toStatus: 'CONFIRMED' },
      'failure',
    );
  });

  it('rotateRefreshToken: refresh_token.rotate with no token in the lines, success and failure', async () => {
    const { refreshToken } = await issueRefreshToken(loggedServiceDeps(), { userId: anna, now: NOW });
    const deps = loggedServiceDeps();
    const failing = loggedServiceDeps();

    await inRequest(async () => rotateRefreshToken(deps, { refreshToken, now: NOW }));
    const error = await rejectionOf(
      inRequest(async () => rotateRefreshToken(failing, { refreshToken: 'unknown-token', now: NOW })),
    );

    expectTimedLines(deps.operationLines(), { operation: 'refresh_token.rotate' }, 'success');
    expect(error).toBeInstanceOf(InvalidRefreshTokenError);
    expectTimedLines(failing.operationLines(), { operation: 'refresh_token.rotate' }, 'failure');
    expect(JSON.stringify(deps.operationLines())).not.toContain(refreshToken);
    expect(JSON.stringify(failing.operationLines())).not.toContain('unknown-token');
  });

  it('updateProductPrice: product.price_change with the productId, success and failure', async () => {
    const deps = loggedServiceDeps();
    const failing = loggedServiceDeps();

    await inRequest(async () => updateProductPrice(deps, { productId: KEYBOARD.id, priceMinor: 1 }));
    const error = await rejectionOf(
      inRequest(async () => updateProductPrice(failing, { productId: MISSING_ID, priceMinor: 1 })),
    );

    expectTimedLines(deps.operationLines(), { operation: 'product.price_change', productId: KEYBOARD.id }, 'success');
    expect(error).toBeInstanceOf(NotFoundError);
    expectTimedLines(failing.operationLines(), { operation: 'product.price_change', productId: MISSING_ID }, 'failure');
  });
});
