import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { EVENT_VERSION, EventEnvelope } from '@orders/contracts';
import { testPrisma, testServiceDeps, truncateAll } from '@orders/core/testing';
import {
  REQUEST_ID_LOG_KEY,
  changeOrderStatus,
  createOrder,
  createProduct,
  runWithLogContext,
  updateProductPrice,
} from '../../index.ts';
import { seedProducts } from '../../testing/domain-helpers/index.ts';
import { IDEMPOTENCY_KEY } from '../../testing/order-helpers/index.ts';
import { UUID_V4 } from '../../testing/http/index.ts';
import { ANNA, insertUser } from '../../testing/users/index.ts';

// ---------------------------------------------------------------------------
// FW7 seam: business-logic writes outbox rows; the worker will publish them as contracts'
// EventEnvelope { id, type, version, occurredAt (ISO), payload, requestId? }. A row written by each
// event-producing use case, mapped the way the relay will map it, must parse with exactly that data. requestId is
// present only for a row written inside a request (request_id not null).
// ---------------------------------------------------------------------------

const deps = testServiceDeps;

const KEYBOARD = { id: 1, name: 'Keyboard', priceMinor: 499_000 } as const;
const MOUSE = { id: 2, name: 'Mouse', priceMinor: 199_000 } as const;

interface EnvelopeInput {
  readonly id: string;
  readonly type: string;
  readonly version: number;
  readonly occurredAt: string;
  readonly payload: unknown;
  readonly requestId?: string;
}

/** Every outbox row mapped to the envelope the relay publishes, in (occurred_at, id) order. */
async function envelopesFromOutbox(): Promise<EnvelopeInput[]> {
  const rows = await testPrisma.outboxEvent.findMany({ orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] });
  return rows.map(({ id, type, version, occurredAt, payload, requestId }) => ({
    id,
    type,
    version,
    occurredAt: occurredAt.toISOString(),
    payload,
    ...(requestId === null ? {} : { requestId }),
  }));
}

/** The single envelope in the outbox; anything else fails the test. */
async function onlyEnvelope(): Promise<EnvelopeInput> {
  const envelopes = await envelopesFromOutbox();
  expect(envelopes).toHaveLength(1);
  const [envelope] = envelopes;
  if (envelope === undefined) {
    throw new Error('Expected exactly one outbox row');
  }
  return envelope;
}

function expectParsesExactly(envelope: EnvelopeInput, expected: EnvelopeInput): void {
  expect(envelope).toEqual(expected);
  expect(EventEnvelope.safeParse(envelope)).toEqual({ success: true, data: expected });
}

let anna = 0;

beforeEach(async () => {
  await truncateAll();
  await seedProducts([KEYBOARD, MOUSE]);
  anna = await insertUser(ANNA.email, ANNA.name);
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('outbox row → contracts EventEnvelope', () => {
  it('createOrder: the order.created row parses as an EventEnvelope with exactly its data', async () => {
    // Act
    await createOrder(deps, {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [
        { productId: MOUSE.id, quantity: 2 },
        { productId: KEYBOARD.id, quantity: 1 },
      ],
    });

    // Assert
    const envelope = await onlyEnvelope();
    expectParsesExactly(envelope, {
      id: expect.stringMatching(UUID_V4),
      type: 'order.created',
      version: EVENT_VERSION,
      occurredAt: envelope.occurredAt,
      payload: {
        orderId: 1,
        userId: anna,
        totalMinor: 897_000,
        items: [
          { productId: KEYBOARD.id, quantity: 1, unitPriceMinor: 499_000 },
          { productId: MOUSE.id, quantity: 2, unitPriceMinor: 199_000 },
        ],
      },
    });
  });

  it('changeOrderStatus: the order.status_changed row parses as an EventEnvelope with exactly its data', async () => {
    // Arrange
    const { order } = await createOrder(deps, {
      userId: anna,
      idempotencyKey: IDEMPOTENCY_KEY,
      items: [{ productId: KEYBOARD.id, quantity: 1 }],
    });
    await testPrisma.outboxEvent.deleteMany();

    // Act
    await changeOrderStatus(deps, { orderId: order.id, toStatus: 'CONFIRMED' });

    // Assert
    const envelope = await onlyEnvelope();
    expectParsesExactly(envelope, {
      id: expect.stringMatching(UUID_V4),
      type: 'order.status_changed',
      version: EVENT_VERSION,
      occurredAt: envelope.occurredAt,
      payload: { orderId: order.id, userId: anna, fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
    });
  });

  it('updateProductPrice: the product.price_changed row parses as an EventEnvelope with exactly its data', async () => {
    // Act
    await updateProductPrice(deps, { productId: MOUSE.id, priceMinor: 0 });

    // Assert
    const envelope = await onlyEnvelope();
    expectParsesExactly(envelope, {
      id: expect.stringMatching(UUID_V4),
      type: 'product.price_changed',
      version: EVENT_VERSION,
      occurredAt: envelope.occurredAt,
      payload: { productId: MOUSE.id, oldPriceMinor: 199_000, newPriceMinor: 0 },
    });
  });

  it('createProduct: the product.created row parses as an EventEnvelope with exactly its data', async () => {
    // Arrange: the seeded products took ids 1 and 2 explicitly
    await testPrisma.$executeRaw`SELECT setval('products_id_seq', ${MOUSE.id})`;

    // Act
    const { product } = await createProduct(deps, { name: 'Monitor', priceMinor: 2_499_000 });

    // Assert
    const envelope = await onlyEnvelope();
    expectParsesExactly(envelope, {
      id: expect.stringMatching(UUID_V4),
      type: 'product.created',
      version: EVENT_VERSION,
      occurredAt: envelope.occurredAt,
      payload: { productId: product.id },
    });
    expect(product.id).toBe(MOUSE.id + 1);
  });

  it('a row written inside a request carries its id: requestId is in the envelope and parses with it', async () => {
    // Act
    await runWithLogContext({ [REQUEST_ID_LOG_KEY]: 'req-envelope' }, async () =>
      updateProductPrice(deps, { productId: MOUSE.id, priceMinor: 1 }),
    );

    // Assert
    const envelope = await onlyEnvelope();
    expectParsesExactly(envelope, {
      id: expect.stringMatching(UUID_V4),
      type: 'product.price_changed',
      version: EVENT_VERSION,
      occurredAt: envelope.occurredAt,
      payload: { productId: MOUSE.id, oldPriceMinor: 199_000, newPriceMinor: 1 },
      requestId: 'req-envelope',
    });
  });

  it('occurredAt is the ISO form of the stored occurred_at (UTC, millisecond, Z suffix)', async () => {
    // Act
    await updateProductPrice(deps, { productId: KEYBOARD.id, priceMinor: 1 });

    // Assert
    const envelope = await onlyEnvelope();
    const [stored] = await testPrisma.$queryRaw<{ iso: string }[]>`
      SELECT to_char(date_trunc('milliseconds', occurred_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS iso
      FROM outbox_events`;
    expect(envelope.occurredAt).toBe(stored?.iso);
  });
});
