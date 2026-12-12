import { afterEach, describe, expect, it } from 'vitest';
import type { Redis } from 'ioredis';
import { CACHE_PING_TIMEOUT_MS, createRedisClient, pingCache } from '../../../index.ts';
import { startSilentServer } from '../../../testing/http/index.ts';
import type { SilentServer } from '../../../testing/types.ts';
import { redisUrlOnPort, testRedisUrl, unreachableRedisUrl, waitForRedisReady } from '../../../testing/redis/index.ts';
import { plainClient, recordingLog } from '../../../testing/redis/redis/index.ts';
import { timed } from '../../../testing/timed/index.ts';
import { TIMEOUT_SLACK_MS } from '../../../testing/timeouts/index.ts';

const opened: Redis[] = [];
const servers: SilentServer[] = [];

afterEach(async () => {
  for (const redis of opened.splice(0)) redis.disconnect();
  for (const server of servers.splice(0)) await server.close();
});

function track(redis: Redis): Redis {
  opened.push(redis);
  return redis;
}

// pingCache backs GET /ready: it must answer, true or false, and never hang or throw.
describe('pingCache', () => {
  it('resolves true on a connected client of the test Redis', async () => {
    // Arrange
    const redis = track(createRedisClient(testRedisUrl, recordingLog()));
    await waitForRedisReady(redis);

    // Act
    const { result, elapsedMs } = await timed(() => pingCache(redis));

    // Assert
    expect(result).toBe(true);
    expect(elapsedMs).toBeLessThan(CACHE_PING_TIMEOUT_MS);
  });

  it('resolves false, without throwing, for the app client when the port is closed (connection refused)', async () => {
    // Arrange
    const redis = track(createRedisClient(await unreachableRedisUrl(), recordingLog()));

    // Act
    const { result, elapsedMs } = await timed(() => pingCache(redis));

    // Assert
    expect(result).toBe(false);
    expect(elapsedMs).toBeLessThan(CACHE_PING_TIMEOUT_MS + TIMEOUT_SLACK_MS);
  });

  it('resolves false within its own timeout for a client that queues commands forever on a silent host', async () => {
    // Arrange: a default ioredis client queues the PING while offline and has no command timeout, so only the ping's
    // own timeout ends this wait.
    const server = await startSilentServer();
    servers.push(server);
    const redis = track(plainClient(redisUrlOnPort(server.port)));

    // Act
    const { result, elapsedMs } = await timed(() => pingCache(redis));

    // Assert
    expect(result).toBe(false);
    expect(server.acceptedConnections()).toBeGreaterThan(0);
    expect(elapsedMs).toBeGreaterThanOrEqual(CACHE_PING_TIMEOUT_MS - 1);
    expect(elapsedMs).toBeLessThan(CACHE_PING_TIMEOUT_MS + TIMEOUT_SLACK_MS);
  });
});
