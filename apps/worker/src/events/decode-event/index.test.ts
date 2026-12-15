import { beforeEach, describe, expect, it } from 'vitest';
import { changeOrderStatus, createOrder, createProduct, registerUser, updateProductPrice } from '@orders/core';
import type { Prisma } from '@orders/core';
import { EVENT_VERSION, EventEnvelope, INT4_MAX } from '@orders/contracts';
import { ANNA, testServiceDeps, truncateAll } from '@orders/core/testing';
import { InvalidEventError, decodeEvent } from './index.ts';
import type { OutboxRow } from '../../types.ts';
import { claimAll } from '../../testing/claimed-events/index.ts';
import { insertRawEvent } from '../../testing/outbox-rows/index.ts';

const deps = testServiceDeps;
const EVENT_ID = '00000000-0000-4000-8000-0000000000aa';
const OCCURRED_AT = new Date('2026-01-01T10:00:00.123Z');
const VALID_CREATED = {
  orderId: 1,
  userId: 2,
  totalMinor: 300,
  items: [{ productId: 3, quantity: 1, unitPriceMinor: 300 }],
};

function caught(row: OutboxRow): unknown {
  try {
    decodeEvent(row);
  } catch (error: unknown) {
    return error;
  }
  throw new Error('decodeEvent did not throw');
}

async function insertAndClaim(input: {
  type: string;
  version?: number;
  payload: Prisma.InputJsonValue;
}): Promise<OutboxRow> {
  await insertRawEvent({ id: EVENT_ID, occurredAt: OCCURRED_AT, ...input });
  const [row] = await claimAll();
  if (row === undefined) {
    throw new Error('expected a claimed row');
  }
  return row;
}

function inMemoryRow(overrides: Partial<OutboxRow>): OutboxRow {
  return {
    id: EVENT_ID,
    type: 'order.created',
    version: EVENT_VERSION,
    payload: VALID_CREATED,
    occurredAt: OCCURRED_AT,
    attempts: 0,
    requestId: null,
    ...overrides,
  };
}

beforeEach(async () => {
  await truncateAll();
});

describe('decodeEvent of real scenario rows', () => {
  it('uses version 1 as the supported version', () => {
    expect(decodeEvent(inMemoryRow({ version: EVENT_VERSION })).version).toBe(EVENT_VERSION);
  });

  it('decodes product.created, order.created, order.status_changed and product.price_changed written by the use cases', async () => {
    // Arrange
    const user = await registerUser(deps, { email: 'decode@example.com', name: 'Decode', password: ANNA.password });
    const { product } = await createProduct(deps, { name: 'Keyboard', priceMinor: 1000 });
    const { order } = await createOrder(deps, {
      userId: user.id,
      idempotencyKey: '11111111-1111-4111-8111-111111111111',
      items: [{ productId: product.id, quantity: 2 }],
    });
    await changeOrderStatus(deps, { orderId: order.id, toStatus: 'CONFIRMED' });
    await updateProductPrice(deps, { productId: product.id, priceMinor: 1500 });
    const rows = await claimAll();

    // Act
    const envelopes = rows.map(decodeEvent);

    // Assert
    expect(envelopes.map((envelope) => envelope.type)).toEqual([
      'product.created',
      'order.created',
      'order.status_changed',
      'product.price_changed',
    ]);
    expect(envelopes.map((envelope) => envelope.payload)).toEqual([
      { productId: product.id },
      {
        orderId: order.id,
        userId: user.id,
        totalMinor: 2000,
        items: [{ productId: product.id, quantity: 2, unitPriceMinor: 1000 }],
      },
      { orderId: order.id, userId: user.id, fromStatus: 'CREATED', toStatus: 'CONFIRMED' },
      { productId: product.id, oldPriceMinor: 1000, newPriceMinor: 1500 },
    ]);
    envelopes.forEach((envelope, index) => {
      const row = rows[index];
      expect(envelope.id).toBe(row?.id);
      expect(envelope.version).toBe(1);
      expect(envelope.occurredAt).toBe(row?.occurredAt.toISOString());
      expect(EventEnvelope.parse(envelope)).toEqual(envelope);
    });
  });

  it('renders occurredAt as the ISO string of the row timestamp, milliseconds included', async () => {
    // Arrange
    const row = await insertAndClaim({ type: 'order.created', payload: VALID_CREATED });

    // Act
    const envelope = decodeEvent(row);

    // Assert
    expect(envelope).toEqual({
      id: EVENT_ID,
      type: 'order.created',
      version: EVENT_VERSION,
      occurredAt: '2026-01-01T10:00:00.123Z',
      payload: VALID_CREATED,
    });
  });

  it("carries the row's request_id as the envelope's requestId", async () => {
    // Arrange
    await insertRawEvent({
      id: EVENT_ID,
      occurredAt: OCCURRED_AT,
      type: 'order.created',
      payload: VALID_CREATED,
      requestId: 'req-decoded',
    });
    const [row] = await claimAll();

    // Act
    const envelope = row === undefined ? undefined : decodeEvent(row);

    // Assert
    expect(envelope).toEqual({
      id: EVENT_ID,
      type: 'order.created',
      version: EVENT_VERSION,
      occurredAt: '2026-01-01T10:00:00.123Z',
      payload: VALID_CREATED,
      requestId: 'req-decoded',
    });
  });

  it('leaves requestId out for a row written outside a request (request_id NULL), so the envelope still parses', () => {
    // Act
    const envelope = decodeEvent(inMemoryRow({ requestId: null }));

    // Assert
    expect('requestId' in envelope).toBe(false);
    expect(EventEnvelope.parse(envelope)).toEqual(envelope);
  });
});

describe('decodeEvent rejections', () => {
  it('rejects an unsupported version with the exact message', async () => {
    // Arrange
    const row = await insertAndClaim({ type: 'order.created', version: EVENT_VERSION + 1, payload: VALID_CREATED });

    // Act
    const error = caught(row);

    // Assert
    expect(error).toBeInstanceOf(InvalidEventError);
    expect(error).toMatchObject({
      name: 'InvalidEventError',
      message: `unsupported event version ${String(EVENT_VERSION + 1)} for order.created`,
    });
  });

  it('accepts version 1 of the same payload (last valid version)', async () => {
    // Arrange
    const row = await insertAndClaim({ type: 'order.created', version: EVENT_VERSION, payload: VALID_CREATED });

    // Act
    const envelope = decodeEvent(row);

    // Assert
    expect(envelope.version).toBe(1);
  });

  it.each([
    {
      label: 'empty payload for order.created',
      type: 'order.created',
      payload: {},
      paths: ['payload.orderId', 'payload.userId', 'payload.totalMinor', 'payload.items'],
    },
    {
      label: 'orderId as a string',
      type: 'order.created',
      payload: { ...VALID_CREATED, orderId: '1' },
      paths: ['payload.orderId'],
    },
    {
      label: 'unknown toStatus',
      type: 'order.status_changed',
      payload: { orderId: 1, userId: 2, fromStatus: 'CREATED', toStatus: 'CANCELLED' },
      paths: ['payload.toStatus'],
    },
    {
      label: 'newPriceMinor above int4',
      type: 'product.price_changed',
      payload: { productId: 1, oldPriceMinor: 1, newPriceMinor: INT4_MAX + 1 },
      paths: ['payload.newPriceMinor'],
    },
    {
      label: 'fractional productId for product.created',
      type: 'product.created',
      payload: { productId: 1.5 },
      paths: ['payload.productId'],
    },
    {
      label: 'array payload',
      type: 'order.created',
      payload: [VALID_CREATED],
      paths: ['payload'],
    },
  ])('rejects $label with the zod paths', async ({ type, payload, paths }) => {
    // Arrange
    const row = await insertAndClaim({ type, payload });

    // Act
    const error = caught(row);

    // Assert
    expect(error).toBeInstanceOf(InvalidEventError);
    expect(error).toMatchObject({
      name: 'InvalidEventError',
      message: expect.stringMatching(/^invalid event envelope: /),
    });
    for (const path of paths) {
      expect(error).toHaveProperty('message', expect.stringContaining(`${path}: `));
    }
  });

  it('accepts newPriceMinor at int4 max (last valid)', async () => {
    // Arrange
    const row = await insertAndClaim({
      type: 'product.price_changed',
      payload: { productId: 1, oldPriceMinor: 1, newPriceMinor: INT4_MAX },
    });

    // Act
    const envelope = decodeEvent(row);

    // Assert
    expect(envelope.payload).toEqual({ productId: 1, oldPriceMinor: 1, newPriceMinor: INT4_MAX });
  });

  it('rejects a JSON null payload with the payload path', () => {
    // Arrange
    const row = inMemoryRow({ payload: null });

    // Act
    const error = caught(row);

    // Assert
    expect(error).toBeInstanceOf(InvalidEventError);
    expect(error).toHaveProperty('message', expect.stringMatching(/^invalid event envelope: .*payload: /));
  });

  it('rejects an unknown type through the schema check', () => {
    // Arrange
    const row = inMemoryRow({ type: 'order.deleted' });

    // Act
    const error = caught(row);

    // Assert
    expect(error).toBeInstanceOf(InvalidEventError);
    expect(error).toHaveProperty('message', expect.stringMatching(/^invalid event envelope: .*type: /));
  });

  it('does not put the offending value into the message', async () => {
    // Arrange
    const row = await insertAndClaim({ type: 'order.created', payload: { ...VALID_CREATED, orderId: 'secret-value' } });

    // Act
    const error = caught(row);

    // Assert
    expect(error).toBeInstanceOf(InvalidEventError);
    expect(error).toHaveProperty('message', expect.stringContaining('payload.orderId: '));
    expect(error).not.toHaveProperty('message', expect.stringContaining('secret-value'));
  });
});
