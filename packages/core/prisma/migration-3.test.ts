import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { testPrisma, truncateAll } from '../src/testing/db/index.ts';
import { ANNA } from '../src/testing/users/index.ts';
import { IDEMPOTENCY_KEY } from '../src/testing/order-helpers/index.ts';

// ---------------------------------------------------------------------------
// Migration №3 (final fix wave FW4): the ordering-relevant timestamps come from the DB
// clock at statement time (clock_timestamp()), not from the transaction start
// (CURRENT_TIMESTAMP/now()), and orders get keyset indexes. The exact column defaults and
// index definitions are pinned in schema.test.ts / core-schema.test.ts; this file pins the
// behaviour those defaults must produce.
// ---------------------------------------------------------------------------

interface DefaultedTimestamps {
  readonly orderCreatedAfterTxStart: boolean;
  readonly historyChangedAfterTxStart: boolean;
  readonly outboxOccurredAfterTxStart: boolean;
  readonly tokenCreatedAfterTxStart: boolean;
  readonly orderCreatedEqualsTxStart: boolean;
}

interface Stamp {
  readonly stamp: Date;
}

beforeEach(async () => {
  await truncateAll();
});

afterAll(async () => {
  await testPrisma.$disconnect();
});

describe('migration №3: timestamp defaults are the statement-time DB clock (clock_timestamp())', () => {
  it('rows inserted with defaults inside one transaction get a time after the transaction start, not now()', async () => {
    // Act: the transaction starts, waits 5 ms, then inserts one row per table using only the defaults.
    const result = await testPrisma.$transaction(async (tx): Promise<DefaultedTimestamps> => {
      await tx.$executeRaw`SELECT pg_sleep(0.005)`;
      const [user] = await tx.$queryRaw<{ id: number }[]>`
        INSERT INTO users (email, name, password_hash) VALUES (${ANNA.email}, ${ANNA.name}, 'h') RETURNING id`;
      const userId = user?.id ?? 0;
      const [order] = await tx.$queryRaw<{ id: number; after: boolean; equals: boolean }[]>`
        INSERT INTO orders (user_id, updated_at, idempotency_key, request_hash)
        VALUES (${userId}, now(), ${IDEMPOTENCY_KEY}, 'hash-1')
        RETURNING id, created_at > now() AS after, created_at = now() AS equals`;
      const orderId = order?.id ?? 0;
      const [history] = await tx.$queryRaw<{ after: boolean }[]>`
        INSERT INTO order_status_history (order_id, from_status, to_status)
        VALUES (${orderId}, NULL, 'CREATED') RETURNING changed_at > now() AS after`;
      const [outbox] = await tx.$queryRaw<{ after: boolean }[]>`
        INSERT INTO outbox_events (type, payload) VALUES ('order.created', '{}'::jsonb)
        RETURNING occurred_at > now() AS after`;
      const [token] = await tx.$queryRaw<{ after: boolean }[]>`
        INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at)
        VALUES (${userId}, gen_random_uuid(), 'token-hash-1', now() + interval '1 day')
        RETURNING created_at > now() AS after`;
      return {
        orderCreatedAfterTxStart: order?.after ?? false,
        historyChangedAfterTxStart: history?.after ?? false,
        outboxOccurredAfterTxStart: outbox?.after ?? false,
        tokenCreatedAfterTxStart: token?.after ?? false,
        orderCreatedEqualsTxStart: order?.equals ?? true,
      };
    });

    // Assert
    expect(result).toEqual({
      orderCreatedAfterTxStart: true,
      historyChangedAfterTxStart: true,
      outboxOccurredAfterTxStart: true,
      tokenCreatedAfterTxStart: true,
      orderCreatedEqualsTxStart: false,
    });
  });

  it('two outbox events inserted in one transaction get strictly increasing occurred_at (relay order)', async () => {
    // Act
    const stamps = await testPrisma.$transaction(async (tx): Promise<readonly Stamp[]> => {
      const first = await tx.$queryRaw<Stamp[]>`
        INSERT INTO outbox_events (type, payload) VALUES ('order.created', '{"n":1}'::jsonb) RETURNING occurred_at AS stamp`;
      await tx.$executeRaw`SELECT pg_sleep(0.002)`;
      const second = await tx.$queryRaw<Stamp[]>`
        INSERT INTO outbox_events (type, payload) VALUES ('order.created', '{"n":2}'::jsonb) RETURNING occurred_at AS stamp`;
      return [...first, ...second];
    });

    // Assert
    expect(stamps).toHaveLength(2);
    expect(stamps[1]?.stamp.getTime() ?? 0).toBeGreaterThan(stamps[0]?.stamp.getTime() ?? Number.POSITIVE_INFINITY);
  });

  it('products.created_at and users.created_at keep CURRENT_TIMESTAMP (equal to the transaction start)', async () => {
    // Act
    const rows = await testPrisma.$transaction(async (tx): Promise<readonly { equals: boolean }[]> => {
      await tx.$executeRaw`SELECT pg_sleep(0.005)`;
      const users = await tx.$queryRaw<{ equals: boolean }[]>`
        INSERT INTO users (email, name, password_hash) VALUES ('bob@example.com', 'Bob', 'h')
        RETURNING created_at = now() AS equals`;
      const products = await tx.$queryRaw<{ equals: boolean }[]>`
        INSERT INTO products (name, price_minor, updated_at) VALUES ('Tea', 100, now())
        RETURNING created_at = now() AS equals`;
      return [...users, ...products];
    });

    // Assert
    expect(rows).toEqual([{ equals: true }, { equals: true }]);
  });
});
