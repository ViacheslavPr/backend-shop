import { PrismaPg } from '@prisma/adapter-pg';
import { afterAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '../../../../generated/prisma/client.ts';
import { MS_PER_SECOND } from '../../../shared/time/index.ts';
import { testDatabaseUrl, toDbErrorInfo } from '../../../testing/db/index.ts';
import { timed } from '../../../testing/timed/index.ts';
import { TEST_STATEMENT_TIMEOUT_MS } from '../../../testing/timeouts/index.ts';
import { QUERY_CANCELED } from '../db-unavailable/index.ts';
import { queryWithStatementTimeout } from './index.ts';
import { rejectionOf } from '../../../testing/rejection-of/index.ts';

// Far past the timeout, so only the server-side cancel can end the statement within the assertion below.
const SLEEP_MS = TEST_STATEMENT_TIMEOUT_MS * 20;

// One connection: the query after a cancelled statement must run on the very connection that statement used.
const singleConnectionPrisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString: testDatabaseUrl, max: 1 }),
});

async function statementTimeoutSetting(): Promise<string | undefined> {
  const rows = await singleConnectionPrisma.$queryRaw<{ statement_timeout: string }[]>`SHOW statement_timeout`;
  return rows[0]?.statement_timeout;
}

describe('queryWithStatementTimeout', () => {
  afterAll(async () => {
    await singleConnectionPrisma.$disconnect();
  });

  it('runs the query with statement_timeout set to timeoutMs and returns its rows', async () => {
    // Act
    const rows = await queryWithStatementTimeout(
      singleConnectionPrisma,
      singleConnectionPrisma.$queryRaw<{ setting: string }[]>`SELECT current_setting('statement_timeout') AS setting`,
      TEST_STATEMENT_TIMEOUT_MS,
    );

    // Assert
    expect(rows).toEqual([{ setting: `${TEST_STATEMENT_TIMEOUT_MS}ms` }]);
  });

  it('PostgreSQL cancels a statement that outlives the timeout (57014) and the connection comes back with its default timeout', async () => {
    // Arrange
    const defaultSetting = await statementTimeoutSetting();
    expect(defaultSetting).not.toBe(`${TEST_STATEMENT_TIMEOUT_MS}ms`);

    // Act
    const { result: error, elapsedMs } = await timed(() =>
      rejectionOf(
        queryWithStatementTimeout(
          singleConnectionPrisma,
          singleConnectionPrisma.$queryRaw`SELECT pg_sleep(${SLEEP_MS / MS_PER_SECOND})`,
          TEST_STATEMENT_TIMEOUT_MS,
        ),
      ),
    );

    // Assert
    expect(toDbErrorInfo(error).pgCode).toBe(QUERY_CANCELED);
    expect(elapsedMs).toBeGreaterThanOrEqual(TEST_STATEMENT_TIMEOUT_MS - 1);
    expect(elapsedMs).toBeLessThan(SLEEP_MS);
    expect(await statementTimeoutSetting()).toBe(defaultSetting);
  });
});
