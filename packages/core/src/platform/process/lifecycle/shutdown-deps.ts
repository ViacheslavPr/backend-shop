import type { ShutdownApp, ShutdownClients, ShutdownDeps } from '../../http/types.ts';


/** Wires a service's app and clients into the dependencies of `createShutdownHandler`. */
export function buildShutdownDeps(app: ShutdownApp, clients: ShutdownClients, timeoutMs: number): ShutdownDeps {
  return {
    closeApp: async () => {
      await app.close();
    },
    disconnect: async () => {
      // Synchronous and first on purpose: a cache has nothing to flush, and a failing prisma disconnect must not skip it.
      clients.redis.disconnect();
      await clients.prisma.$disconnect();
    },
    exit: (code) => process.exit(code),
    log: app.log,
    timeoutMs,
  };
}
