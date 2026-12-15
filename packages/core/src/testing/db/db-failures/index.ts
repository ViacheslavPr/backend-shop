import { STARTING_UP, TOO_MANY_CLIENTS, rejectStartup, withFakePostgres } from '../fake-postgres/index.ts';
import { fillPool } from '../pool/index.ts';
import { captureStatementTimeoutFailures, captureUserCancelFailure } from '../statement-timeout/index.ts';
import { captureTerminatedBackendFailures } from '../terminated-backend/index.ts';
import { testDatabaseUrl, testPrisma, truncateAll } from '../truncate/index.ts';
import { databaseUrlOnPort, unreachableDatabaseUrl } from '../unreachable-url/index.ts';
import { withClient } from '../with-client/index.ts';
import { deferred } from '../../deferred/index.ts';
import { startSilentServer } from '../../http/silent-server/index.ts';
import type { CapturedFailure, PostgresRefusal } from '../../types.ts';
import { rejectionOf } from '../../rejection-of/index.ts';

/** maxWait of the client whose pool is full: short, so its P2028 arrives long before the 3 s slot-wait timeout. */
const POOL_FULL_MAX_WAIT_MS = 250;
/** A host name that never resolves (RFC 6761 reserves `.invalid`). */
const UNRESOLVABLE_HOST = 'db.invalid';
/** The stored expiry and the hash of a refresh token whose user does not exist (only the FK matters). */
const ORPHAN_TOKEN_EXPIRY = new Date('2030-01-01T00:00:00.000Z');
const ORPHAN_TOKEN_HASH = 'orphan-token-hash';
/** truncateAll restarts identities, so the one user the failures leave behind is 1 and 2 does not exist. */
const MISSING_USER_ID = 2;
/** An interactive transaction that outlives its own timeout: the next query in it meets an expired transaction. */
const SHORT_TX_TIMEOUT_MS = 50;
const TX_OVERRUN_MS = SHORT_TX_TIMEOUT_MS * 4;

async function refusedFailures(): Promise<CapturedFailure[]> {
  return withClient(await unreachableDatabaseUrl(), async (prisma) => [
    { name: 'connection refused, model query', error: await rejectionOf(prisma.user.findMany()) },
    { name: 'connection refused, raw query', error: await rejectionOf(prisma.$queryRaw`SELECT 1`) },
    {
      name: 'connection refused, interactive transaction',
      error: await rejectionOf(prisma.$transaction(async (tx) => tx.user.findMany())),
    },
  ]);
}

async function unresolvableHostFailures(): Promise<CapturedFailure[]> {
  const url = new URL(testDatabaseUrl);
  url.hostname = UNRESOLVABLE_HOST;
  return withClient(url.toString(), async (prisma) => [
    { name: 'host not found, model query', error: await rejectionOf(prisma.user.findMany()) },
  ]);
}

async function resetFailures(): Promise<CapturedFailure[]> {
  return withFakePostgres(
    (socket) => socket.resetAndDestroy(),
    async (port) =>
      withClient(databaseUrlOnPort(port), async (prisma) => [
        { name: 'connection reset, model query', error: await rejectionOf(prisma.user.findMany()) },
        { name: 'connection reset, raw query', error: await rejectionOf(prisma.$queryRaw`SELECT 1`) },
      ]),
  );
}

async function closedByServerFailures(): Promise<CapturedFailure[]> {
  return withFakePostgres(
    (socket) => socket.end(),
    async (port) =>
      withClient(databaseUrlOnPort(port), async (prisma) => [
        { name: 'connection closed by the server, model query', error: await rejectionOf(prisma.user.findMany()) },
      ]),
  );
}

async function silentHostFailures(): Promise<CapturedFailure[]> {
  const server = await startSilentServer();
  try {
    return await withClient(databaseUrlOnPort(server.port), async (prisma) => [
      { name: 'new-connection timeout, model query', error: await rejectionOf(prisma.user.findMany()) },
    ]);
  } finally {
    await server.close();
  }
}

/** Postgres refuses the connection during startup with a FATAL ErrorResponse: the client never gets a session. */
async function rejectedStartupFailures(refusal: PostgresRefusal): Promise<CapturedFailure[]> {
  const { sqlState } = refusal;
  return withFakePostgres(rejectStartup(refusal), async (port) =>
    withClient(databaseUrlOnPort(port), async (prisma) => [
      { name: `startup rejected with ${sqlState}, model query`, error: await rejectionOf(prisma.user.findMany()) },
      { name: `startup rejected with ${sqlState}, raw query`, error: await rejectionOf(prisma.$queryRaw`SELECT 1`) },
    ]),
  );
}

async function poolFullFailures(): Promise<CapturedFailure[]> {
  return withClient(
    testDatabaseUrl,
    async (prisma) => {
      const release = deferred();
      const holders = await fillPool(prisma, release.promise);
      try {
        const [transaction, query] = await Promise.all([
          rejectionOf(prisma.$transaction(async (tx) => tx.user.findMany())),
          rejectionOf(prisma.user.findMany()),
        ]);
        return [
          { name: 'pool full, transaction start timeout', error: transaction },
          { name: 'pool full, slot wait timeout', error: query },
        ];
      } finally {
        release.resolve();
        await Promise.all(holders);
      }
    },
    { transactionMaxWaitMs: POOL_FULL_MAX_WAIT_MS },
  );
}

/**
 * Real errors of a Prisma client whose Postgres cannot serve it, one per shape: refused, unresolvable, reset and
 * closed connections, a host that never answers, a server refusing the session (too many clients, starting up), a
 * terminated backend, a statement cancelled at statement_timeout, and a full pool. Captured from live failures, never built by hand.
 */
export async function captureUnavailableDatabaseFailures(): Promise<readonly CapturedFailure[]> {
  const groups = await Promise.all([
    refusedFailures(),
    unresolvableHostFailures(),
    resetFailures(),
    closedByServerFailures(),
    silentHostFailures(),
    rejectedStartupFailures(TOO_MANY_CLIENTS),
    rejectedStartupFailures(STARTING_UP),
    captureTerminatedBackendFailures(),
    captureStatementTimeoutFailures(),
    poolFullFailures(),
  ]);
  return groups.flat();
}

async function expiredTransactionFailure(): Promise<unknown> {
  return rejectionOf(
    testPrisma.$transaction(
      async (tx) => {
        await new Promise((resolve) => setTimeout(resolve, TX_OVERRUN_MS));
        return tx.user.findMany();
      },
      { timeout: SHORT_TX_TIMEOUT_MS },
    ),
  );
}

/**
 * Real errors of a healthy database refusing a request: constraint violations, a missing row, an expired transaction
 * and a client-side validation error. Empties every table first and leaves one user behind.
 */
export async function captureOtherDatabaseFailures(): Promise<readonly CapturedFailure[]> {
  await truncateAll();
  const user = { email: 'taken@example.com', name: 'Taken', passwordHash: 'hash' };
  await testPrisma.user.create({ data: user });
  return [
    { name: 'unique violation (P2002)', error: await rejectionOf(testPrisma.user.create({ data: user })) },
    {
      name: 'unique violation in a raw query (P2010)',
      error: await rejectionOf(
        testPrisma.$executeRaw`INSERT INTO users (email, name, password_hash) VALUES (${user.email}, ${user.name}, ${user.passwordHash})`,
      ),
    },
    {
      name: 'foreign key violation (P2003)',
      error: await rejectionOf(
        testPrisma.refreshToken.create({
          data: {
            userId: MISSING_USER_ID,
            familyId: crypto.randomUUID(),
            tokenHash: ORPHAN_TOKEN_HASH,
            expiresAt: ORPHAN_TOKEN_EXPIRY,
          },
        }),
      ),
    },
    {
      name: 'record to update not found (P2025)',
      error: await rejectionOf(testPrisma.user.update({ where: { id: MISSING_USER_ID }, data: { name: 'x' } })),
    },
    { name: 'expired interactive transaction (P2028)', error: await expiredTransactionFailure() },
    await captureUserCancelFailure(),
    {
      name: 'validation error',
      error: await rejectionOf(testPrisma.user.create({ data: { ...user, createdAt: new Date(Number.NaN) } })),
    },
  ];
}
