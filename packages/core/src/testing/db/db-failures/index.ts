import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import type { PrismaClient } from '../../../../generated/prisma/client.ts';
import { createPrismaClient } from '../../../platform/db/create-prisma-client/index.ts';
import { captureRejection } from '../db-error/index.ts';
import { testDatabaseUrl, testPrisma, truncateAll } from '../truncate/index.ts';
import { databaseUrlOnPort, unreachableDatabaseUrl } from '../unreachable-url/index.ts';
import { ANY_PORT, LOOPBACK } from '../../http/free-port/index.ts';
import { startSilentServer } from '../../http/silent-server/index.ts';
import { TEST_TX_TIMEOUT_MS, TEST_WAIT_MS } from '../../timeouts/index.ts';
import type { CapturedFailure } from '../../types.ts';
import type { CreatePrismaClientOptions } from '../../../platform/db/types.ts';

/** The connections PrismaPg's pool holds (pg's default): this many open transactions leave no slot for the next query. */
export const POOL_SIZE = 10;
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

// A client reset when the server closes is expected; without a listener it would crash the run.
function ignoreClientReset(): void {}

async function withClient<T>(url: string, use: (prisma: PrismaClient) => Promise<T>, options?: CreatePrismaClientOptions): Promise<T> {
  const prisma = createPrismaClient(url, options);
  try {
    return await use(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

/** A loopback TCP server that hands every accepted socket to `onConnection`, for as long as `use` runs. */
async function withTcpServer<T>(onConnection: (socket: Socket) => void, use: (port: number) => Promise<T>): Promise<T> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', ignoreClientReset);
    onConnection(socket);
  });
  await new Promise<void>((resolve) => server.listen(ANY_PORT, LOOPBACK, resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('no port assigned');
  }
  try {
    return await use(address.port);
  } finally {
    // A half-closed socket would keep server.close waiting forever.
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function refusedFailures(): Promise<CapturedFailure[]> {
  return withClient(await unreachableDatabaseUrl(), async (prisma) => [
    { name: 'connection refused, model query', error: await captureRejection(prisma.user.findMany()) },
    { name: 'connection refused, raw query', error: await captureRejection(prisma.$queryRaw`SELECT 1`) },
    {
      name: 'connection refused, interactive transaction',
      error: await captureRejection(prisma.$transaction(async (tx) => tx.user.findMany())),
    },
  ]);
}

async function unresolvableHostFailures(): Promise<CapturedFailure[]> {
  const url = new URL(testDatabaseUrl);
  url.hostname = UNRESOLVABLE_HOST;
  return withClient(url.toString(), async (prisma) => [
    { name: 'host not found, model query', error: await captureRejection(prisma.user.findMany()) },
  ]);
}

async function resetFailures(): Promise<CapturedFailure[]> {
  return withTcpServer(
    (socket) => socket.resetAndDestroy(),
    async (port) =>
      withClient(databaseUrlOnPort(port), async (prisma) => [
        { name: 'connection reset, model query', error: await captureRejection(prisma.user.findMany()) },
        { name: 'connection reset, raw query', error: await captureRejection(prisma.$queryRaw`SELECT 1`) },
      ]),
  );
}

async function closedByServerFailures(): Promise<CapturedFailure[]> {
  return withTcpServer(
    (socket) => socket.end(),
    async (port) =>
      withClient(databaseUrlOnPort(port), async (prisma) => [
        { name: 'connection closed by the server, model query', error: await captureRejection(prisma.user.findMany()) },
      ]),
  );
}

async function silentHostFailures(): Promise<CapturedFailure[]> {
  const server = await startSilentServer();
  try {
    return await withClient(databaseUrlOnPort(server.port), async (prisma) => [
      { name: 'new-connection timeout, model query', error: await captureRejection(prisma.user.findMany()) },
    ]);
  } finally {
    await server.close();
  }
}

/** A promise and the function that resolves it (the tsconfig lib predates Promise.withResolvers). */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Holds every pooled connection in an open transaction until `released`; resolves once all of them are open. */
async function fillPool(prisma: PrismaClient, released: Promise<void>): Promise<Promise<void>[]> {
  const opened: Promise<void>[] = [];
  const holders = Array.from({ length: POOL_SIZE }, async () => {
    const { promise, resolve } = deferred();
    opened.push(promise);
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1`;
        resolve();
        await released;
      },
      { maxWait: TEST_WAIT_MS, timeout: TEST_TX_TIMEOUT_MS },
    );
  });
  await Promise.all(opened);
  return holders;
}

async function poolFullFailures(): Promise<CapturedFailure[]> {
  return withClient(
    testDatabaseUrl,
    async (prisma) => {
      const release = deferred();
      const holders = await fillPool(prisma, release.promise);
      try {
        const [transaction, query] = await Promise.all([
          captureRejection(prisma.$transaction(async (tx) => tx.user.findMany())),
          captureRejection(prisma.user.findMany()),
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
 * closed connections, a host that never answers, and a full pool. Captured from live failures, never built by hand.
 */
export async function captureUnavailableDatabaseFailures(): Promise<readonly CapturedFailure[]> {
  const groups = await Promise.all([
    refusedFailures(),
    unresolvableHostFailures(),
    resetFailures(),
    closedByServerFailures(),
    silentHostFailures(),
    poolFullFailures(),
  ]);
  return groups.flat();
}

async function expiredTransactionFailure(): Promise<unknown> {
  return captureRejection(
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
    { name: 'unique violation (P2002)', error: await captureRejection(testPrisma.user.create({ data: user })) },
    {
      name: 'unique violation in a raw query (P2010)',
      error: await captureRejection(
        testPrisma.$executeRaw`INSERT INTO users (email, name, password_hash) VALUES (${user.email}, ${user.name}, ${user.passwordHash})`,
      ),
    },
    {
      name: 'foreign key violation (P2003)',
      error: await captureRejection(
        testPrisma.refreshToken.create({
          data: { userId: MISSING_USER_ID, familyId: crypto.randomUUID(), tokenHash: ORPHAN_TOKEN_HASH, expiresAt: ORPHAN_TOKEN_EXPIRY },
        }),
      ),
    },
    {
      name: 'record to update not found (P2025)',
      error: await captureRejection(testPrisma.user.update({ where: { id: MISSING_USER_ID }, data: { name: 'x' } })),
    },
    { name: 'expired interactive transaction (P2028)', error: await expiredTransactionFailure() },
    {
      name: 'validation error',
      error: await captureRejection(testPrisma.user.create({ data: { ...user, createdAt: new Date(Number.NaN) } })),
    },
  ];
}
