import { setImmediate as nextEventLoopTurn } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LightMyRequestResponse } from 'fastify';
import type { Redis } from 'ioredis';
import { ReadinessResponse } from '@orders/contracts';
import {
  CACHE_PING_TIMEOUT_MS,
  DATABASE_PING_TIMEOUT_MS,
  createPrismaClient,
  createRedisClient,
  pingCache,
  pingDatabase,
} from '../../../../../index.ts';
import type { PrismaClient } from '../../../../../index.ts';
import { databaseUrlOnPort, testPrisma, unreachableDatabaseUrl } from '../../../../../testing/db/index.ts';
import { UUID_V4, expectProblem, startSilentServer } from '../../../../../testing/http/index.ts';
import { buildTestApp } from '../../../../../testing/http/test-app/index.ts';
import { redisUrlOnPort, testRedisUrl, unreachableRedisUrl, waitForRedisReady } from '../../../../../testing/redis/index.ts';
import { plainClient, recordingLog } from '../../../../../testing/redis/redis/index.ts';
import { deferred } from '../../../../../testing/deferred/index.ts';
import { timed } from '../../../../../testing/timed/index.ts';
import { TIMEOUT_SLACK_MS } from '../../../../../testing/timeouts/index.ts';
import type { ReadinessChecks } from '../../../types.ts';
import type { Deferred, SilentServer, TestApp } from '../../../../../testing/types.ts';

const JSON_CONTENT = /^application\/json/;
/** Enough probes at once to exhaust the 10-connection pool if each ran its own database ping. */
const CONCURRENT_PROBES = 20;

// Everything a test opens is closed here, whatever the test asserted.
const apps: TestApp[] = [];
const prismas: PrismaClient[] = [];
const redises: Redis[] = [];
const servers: SilentServer[] = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const server of servers.splice(0)) await server.close();
  for (const prisma of prismas.splice(0)) await prisma.$disconnect();
  for (const redis of redises.splice(0)) redis.disconnect();
});

async function readyRedis(): Promise<Redis> {
  const redis = createRedisClient(testRedisUrl, recordingLog());
  redises.push(redis);
  await waitForRedisReady(redis);
  return redis;
}

async function refusedRedis(): Promise<Redis> {
  const redis = createRedisClient(await unreachableRedisUrl(), recordingLog());
  redises.push(redis);
  return redis;
}

async function refusedPrisma(): Promise<PrismaClient> {
  const prisma = createPrismaClient(await unreachableDatabaseUrl());
  prismas.push(prisma);
  return prisma;
}

/** createHttpApp wired the way the APIs wire it: the real pings of the given clients. */
async function appOver(prisma: PrismaClient, redis: Redis): Promise<TestApp> {
  const testApp = buildTestApp({ database: () => pingDatabase(prisma), cache: () => pingCache(redis) });
  apps.push(testApp);
  await testApp.app.ready();
  return testApp;
}

async function getReady(testApp: TestApp): Promise<LightMyRequestResponse> {
  return testApp.app.inject({ method: 'GET', url: '/ready' });
}

async function getReadyConcurrently(testApp: TestApp): Promise<LightMyRequestResponse[]> {
  return Promise.all(Array.from({ length: CONCURRENT_PROBES }, () => getReady(testApp)));
}

function statusAndBody(responses: readonly LightMyRequestResponse[]): { status: number; body: unknown }[] {
  return responses.map((response) => ({ status: response.statusCode, body: response.json() }));
}

function eachProbeGets<T>(value: T): T[] {
  return Array.from({ length: CONCURRENT_PROBES }, () => value);
}

/** One round of held checks: every call made during the round waits on these gates. */
interface CheckGates {
  readonly database: Deferred<boolean>;
  readonly cache: Deferred<boolean>;
}

/** Checks the test holds in flight: each call is counted and waits on the current round's gates. */
interface GatedChecks {
  readonly checks: ReadinessChecks;
  readonly calls: { database: number; cache: number };
  /** Settles the current round as given; calls made afterwards wait on a fresh round. */
  readonly settleRound: (settle: (gates: CheckGates) => void) => void;
}

function freshGates(): CheckGates {
  return { database: deferred<boolean>(), cache: deferred<boolean>() };
}

function gatedChecks(): GatedChecks {
  const calls = { database: 0, cache: 0 };
  let gates = freshGates();
  const checks: ReadinessChecks = {
    database: async () => {
      calls.database += 1;
      return gates.database.promise;
    },
    cache: async () => {
      calls.cache += 1;
      return gates.cache.promise;
    },
  };
  const settleRound = (settle: (round: CheckGates) => void): void => {
    const round = gates;
    gates = freshGates();
    settle(round);
  };
  return { checks, calls, settleRound };
}

/** A test app over the given checks that counts requests to /ready which reached their handler's doorstep. */
async function countingAppOver(checks: ReadinessChecks): Promise<{ readonly testApp: TestApp; readonly arrivals: () => number }> {
  const testApp = buildTestApp(checks);
  apps.push(testApp);
  let arrived = 0;
  testApp.app.addHook('preHandler', async () => {
    arrived += 1;
  });
  await testApp.app.ready();
  return { testApp, arrivals: () => arrived };
}

/** Waits until every probe has passed its last hook, then one more turn so each has called the handler. */
async function allProbesInFlight(arrivals: () => number): Promise<void> {
  await vi.waitFor(() => {
    expect(arrivals()).toBe(CONCURRENT_PROBES);
  });
  await nextEventLoopTurn();
}

describe('GET /ready with the real pings', () => {
  it('answers 200 ready with both checks up when PostgreSQL and Redis are reachable', async () => {
    // Arrange
    const testApp = await appOver(testPrisma, await readyRedis());

    // Act
    const response = await getReady(testApp);

    // Assert
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(JSON_CONTENT);
    expect(response.headers['x-request-id']).toMatch(UUID_V4);
    expect(response.json()).toEqual({ status: 'ready', checks: { database: 'up', cache: 'up' } });
    expect(ReadinessResponse.parse(response.json())).toEqual(response.json());
  });

  it('still answers 200 ready when only Redis is down: the cache is optional and only reported', async () => {
    // Arrange
    const testApp = await appOver(testPrisma, await refusedRedis());

    // Act
    const response = await getReady(testApp);

    // Assert
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(JSON_CONTENT);
    expect(response.json()).toEqual({ status: 'ready', checks: { database: 'up', cache: 'down' } });
    expect(ReadinessResponse.parse(response.json())).toEqual(response.json());
  });

  it('answers 503 not_ready as JSON (not a problem) when PostgreSQL is down', async () => {
    // Arrange
    const testApp = await appOver(await refusedPrisma(), await readyRedis());

    // Act
    const response = await getReady(testApp);

    // Assert
    expect(response.statusCode).toBe(503);
    expect(response.headers['content-type']).toMatch(JSON_CONTENT);
    expect(response.headers['x-request-id']).toMatch(UUID_V4);
    expect(response.json()).toEqual({ status: 'not_ready', checks: { database: 'down', cache: 'up' } });
    expect(ReadinessResponse.parse(response.json())).toEqual(response.json());
  });

  it('answers 503 not_ready with both checks down when neither dependency is reachable', async () => {
    // Arrange
    const testApp = await appOver(await refusedPrisma(), await refusedRedis());

    // Act
    const response = await getReady(testApp);

    // Assert
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'not_ready', checks: { database: 'down', cache: 'down' } });
  });

  it('answers 503 within the database ping timeout when PostgreSQL accepts the connection and never answers', async () => {
    // Arrange
    const server = await startSilentServer();
    servers.push(server);
    const blackholed = createPrismaClient(databaseUrlOnPort(server.port));
    prismas.push(blackholed);
    const testApp = await appOver(blackholed, await readyRedis());

    // Act
    const { result: response, elapsedMs } = await timed(() => getReady(testApp));

    // Assert
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'not_ready', checks: { database: 'down', cache: 'up' } });
    expect(server.acceptedConnections()).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(DATABASE_PING_TIMEOUT_MS + TIMEOUT_SLACK_MS);
  });

  it('answers 503 within the longer ping timeout when both hosts accept the connection and never answer', async () => {
    // Arrange
    const database = await startSilentServer();
    const cache = await startSilentServer();
    servers.push(database, cache);
    const prisma = createPrismaClient(databaseUrlOnPort(database.port));
    prismas.push(prisma);
    // A default ioredis client (offline queue, no command timeout): its PING waits until the ping's own timeout.
    const redis = plainClient(redisUrlOnPort(cache.port));
    redises.push(redis);
    const testApp = await appOver(prisma, redis);

    // Act
    const { result: response, elapsedMs } = await timed(() => getReady(testApp));

    // Assert
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'not_ready', checks: { database: 'down', cache: 'down' } });
    expect(elapsedMs).toBeLessThan(Math.max(DATABASE_PING_TIMEOUT_MS, CACHE_PING_TIMEOUT_MS) + TIMEOUT_SLACK_MS);
  });
});

describe('GET /ready runs its checks on every request', () => {
  it('reports a change of state at once: up, then down, then up again, with one call of each check per request', async () => {
    // Arrange: checks the test switches, so the next answer must reflect the switch, not a remembered result.
    let databaseUp = true;
    let cacheUp = true;
    const calls = { database: 0, cache: 0 };
    const testApp = buildTestApp({
      database: async () => {
        calls.database += 1;
        return databaseUp;
      },
      cache: async () => {
        calls.cache += 1;
        return cacheUp;
      },
    });
    apps.push(testApp);
    await testApp.app.ready();

    // Act
    const first = await getReady(testApp);
    databaseUp = false;
    cacheUp = false;
    const second = await getReady(testApp);
    databaseUp = true;
    const third = await getReady(testApp);

    // Assert
    expect([first, second, third].map((response) => ({ status: response.statusCode, body: response.json() }))).toEqual([
      { status: 200, body: { status: 'ready', checks: { database: 'up', cache: 'up' } } },
      { status: 503, body: { status: 'not_ready', checks: { database: 'down', cache: 'down' } } },
      { status: 200, body: { status: 'ready', checks: { database: 'up', cache: 'down' } } },
    ]);
    expect(calls).toEqual({ database: 3, cache: 3 });
  });
});

describe('GET /ready shares one in-flight check between concurrent requests', () => {
  it('runs each check once for every probe that arrives while a check is in flight, and gives each the same answer', async () => {
    // Arrange
    const gated = gatedChecks();
    const { testApp, arrivals } = await countingAppOver(gated.checks);
    const responses = getReadyConcurrently(testApp);
    await allProbesInFlight(arrivals);

    // Act
    gated.settleRound((round) => {
      round.database.resolve(true);
      round.cache.resolve(false);
    });

    // Assert
    expect(statusAndBody(await responses)).toEqual(
      eachProbeGets({ status: 200, body: { status: 'ready', checks: { database: 'up', cache: 'down' } } }),
    );
    expect(gated.calls).toEqual({ database: 1, cache: 1 });
  });

  it('starts a fresh check for the first probe after the shared one settled: no answer is kept', async () => {
    // Arrange
    const gated = gatedChecks();
    const { testApp, arrivals } = await countingAppOver(gated.checks);
    const firstWave = getReadyConcurrently(testApp);
    await allProbesInFlight(arrivals);
    gated.settleRound((round) => {
      round.database.resolve(true);
      round.cache.resolve(true);
    });
    await firstWave;

    // Act
    const next = getReady(testApp);
    await vi.waitFor(() => {
      expect(gated.calls).toEqual({ database: 2, cache: 2 });
    });
    gated.settleRound((round) => {
      round.database.resolve(false);
      round.cache.resolve(true);
    });

    // Assert
    expect(statusAndBody([await next])).toEqual([
      { status: 503, body: { status: 'not_ready', checks: { database: 'down', cache: 'up' } } },
    ]);
  });

  it('a check that rejects in flight fails every waiting probe the way it fails one, and the next probe checks again', async () => {
    // Arrange: a check that breaks its "never throws" promise is an internal error, the same for each probe sharing it.
    const gated = gatedChecks();
    const { testApp, arrivals } = await countingAppOver(gated.checks);
    const responses = getReadyConcurrently(testApp);
    await allProbesInFlight(arrivals);

    // Act
    gated.settleRound((round) => {
      round.database.reject(new Error('database check broke'));
      round.cache.resolve(true);
    });
    const failed = await responses;
    const retry = getReady(testApp);
    await vi.waitFor(() => {
      expect(gated.calls).toEqual({ database: 2, cache: 2 });
    });
    gated.settleRound((round) => {
      round.database.resolve(true);
      round.cache.resolve(true);
    });

    // Assert
    for (const response of failed) expectProblem(response, 500, 'INTERNAL');
    expect(statusAndBody([await retry])).toEqual([
      { status: 200, body: { status: 'ready', checks: { database: 'up', cache: 'up' } } },
    ]);
  });

  it('a wave of probes against a database host that never answers opens one pool connection, not one per probe', async () => {
    // Arrange: without sharing, 20 probes would take all 10 pool slots, each held until the connect timeout.
    const server = await startSilentServer();
    servers.push(server);
    const prisma = createPrismaClient(databaseUrlOnPort(server.port));
    prismas.push(prisma);
    const testApp = await appOver(prisma, await readyRedis());
    const notReady = { status: 503, body: { status: 'not_ready', checks: { database: 'down', cache: 'up' } } };

    // Act
    const firstWave = await getReadyConcurrently(testApp);
    const acceptedAfterFirstWave = server.acceptedConnections();
    const secondWave = await getReadyConcurrently(testApp);

    // Assert
    expect(statusAndBody(firstWave)).toEqual(eachProbeGets(notReady));
    expect(statusAndBody(secondWave)).toEqual(eachProbeGets(notReady));
    expect(acceptedAfterFirstWave).toBe(1);
    expect(server.acceptedConnections()).toBe(2);
  });
});

describe('GET /health next to /ready', () => {
  it('stays 200 { status: "ok" } and asks no dependency, even when both are down', async () => {
    // Arrange: liveness must not depend on PostgreSQL or Redis, or a database outage would restart every pod.
    const calls = { database: 0, cache: 0 };
    const testApp = buildTestApp({
      database: async () => {
        calls.database += 1;
        return false;
      },
      cache: async () => {
        calls.cache += 1;
        return false;
      },
    });
    apps.push(testApp);
    await testApp.app.ready();

    // Act
    const response = await testApp.app.inject({ method: 'GET', url: '/health' });

    // Assert
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(calls).toEqual({ database: 0, cache: 0 });
  });
});
