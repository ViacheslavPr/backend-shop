import { afterEach, describe, expect, it } from 'vitest';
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
import { UUID_V4, startSilentServer } from '../../../../../testing/http/index.ts';
import { buildTestApp } from '../../../../../testing/http/test-app/index.ts';
import { redisUrlOnPort, testRedisUrl, unreachableRedisUrl, waitForRedisReady } from '../../../../../testing/redis/index.ts';
import { plainClient, recordingLog } from '../../../../../testing/redis/redis/index.ts';
import { timed } from '../../../../../testing/timed/index.ts';
import { TIMEOUT_SLACK_MS } from '../../../../../testing/timeouts/index.ts';
import type { SilentServer, TestApp } from '../../../../../testing/types.ts';

const JSON_CONTENT = /^application\/json/;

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
