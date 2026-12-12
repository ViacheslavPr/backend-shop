import type { ShutdownApp, ShutdownClients, ShutdownDeps } from '../../types.ts';

/** Wires a service's app and clients into the dependencies of `createShutdownHandler`. */
export function buildShutdownDeps(app: ShutdownApp, clients: ShutdownClients, timeoutMs: number): ShutdownDeps {
  return {
    closeApp: async () => {
      await app.close();
    },
    // async: the synchronous throw of an ioredis disconnect becomes a rejection like any other step failure.
    disconnectCache: async () => {
      clients.redis.disconnect();
    },
    disconnectDatabase: async () => {
      await clients.prisma.$disconnect();
    },
    exit: (code) => process.exit(code),
    log: app.log,
    timeoutMs,
  };
}
