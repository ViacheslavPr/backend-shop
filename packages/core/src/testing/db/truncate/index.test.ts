import { describe, expect, it } from 'vitest';
import { DATABASE_TRANSACTION_TIMEOUT_MS } from '../../../platform/db/create-prisma-client/index.ts';
import {
  TEST_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  TEST_LOCK_HOLD_LIMIT_MS,
  TEST_TX_TIMEOUT_MS,
  TEST_WAIT_MS,
} from '../../timeouts/index.ts';
import { testPrisma } from './index.ts';

// testPrisma runs every gate transaction of the suites (lock-gate, lock-races, row locks, deletion races, the worker's
// outbox lock). A gate sits idle inside its transaction while contenders start, so PostgreSQL's
// idle_in_transaction_session_timeout must outlast the longest hold, not the client's 5 s transaction timeout.
describe('testPrisma', () => {
  it('outlasts every gate hold with its idle-in-transaction timeout', () => {
    // Assert
    expect(TEST_IDLE_IN_TRANSACTION_TIMEOUT_MS).toBeGreaterThan(TEST_LOCK_HOLD_LIMIT_MS);
    expect(TEST_LOCK_HOLD_LIMIT_MS).toBeGreaterThanOrEqual(TEST_TX_TIMEOUT_MS);
    expect(TEST_TX_TIMEOUT_MS).toBeGreaterThan(TEST_WAIT_MS);
    expect(TEST_IDLE_IN_TRANSACTION_TIMEOUT_MS).toBeGreaterThan(DATABASE_TRANSACTION_TIMEOUT_MS);
  });

  it('opens its connections with TEST_IDLE_IN_TRANSACTION_TIMEOUT_MS', async () => {
    // Act
    const rows = await testPrisma.$queryRaw<{ setting: string }[]>`
      SELECT setting FROM pg_settings WHERE name = 'idle_in_transaction_session_timeout'`;

    // Assert
    expect(rows.map(({ setting }) => Number(setting))).toEqual([TEST_IDLE_IN_TRANSACTION_TIMEOUT_MS]);
  });
});
