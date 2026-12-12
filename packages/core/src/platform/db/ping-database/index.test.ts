import { describe, expect, it } from 'vitest';
import { DATABASE_PING_TIMEOUT_MS, createPrismaClient, pingDatabase } from '../../../index.ts';
import { databaseUrlOnPort, testPrisma, unreachableDatabaseUrl } from '../../../testing/db/index.ts';
import { startSilentServer } from '../../../testing/http/index.ts';
import { timed } from '../../../testing/timed/index.ts';
import { TIMEOUT_SLACK_MS } from '../../../testing/timeouts/index.ts';

// pingDatabase backs GET /ready: it must answer, true or false, and never hang or throw.
describe('pingDatabase', () => {
  it('resolves true against the reachable test database', async () => {
    // Act
    const { result, elapsedMs } = await timed(() => pingDatabase(testPrisma));

    // Assert
    expect(result).toBe(true);
    expect(elapsedMs).toBeLessThan(DATABASE_PING_TIMEOUT_MS);
  });

  it('resolves false, without throwing, when the port is closed (connection refused)', async () => {
    // Arrange
    const prisma = createPrismaClient(await unreachableDatabaseUrl());
    try {
      // Act
      const { result, elapsedMs } = await timed(() => pingDatabase(prisma));

      // Assert
      expect(result).toBe(false);
      expect(elapsedMs).toBeLessThan(DATABASE_PING_TIMEOUT_MS + TIMEOUT_SLACK_MS);
    } finally {
      await prisma.$disconnect();
    }
  });

  it('resolves false within its own timeout when the host accepts the connection and never answers', async () => {
    // Arrange: the client's connect timeout is longer than the ping's, so only the ping's own timeout ends this wait.
    const server = await startSilentServer();
    const prisma = createPrismaClient(databaseUrlOnPort(server.port));
    try {
      // Act
      const { result, elapsedMs } = await timed(() => pingDatabase(prisma));

      // Assert
      expect(result).toBe(false);
      expect(server.acceptedConnections()).toBeGreaterThan(0);
      expect(elapsedMs).toBeGreaterThanOrEqual(DATABASE_PING_TIMEOUT_MS - 1);
      expect(elapsedMs).toBeLessThan(DATABASE_PING_TIMEOUT_MS + TIMEOUT_SLACK_MS);
    } finally {
      await server.close();
      await prisma.$disconnect();
    }
  });
});
