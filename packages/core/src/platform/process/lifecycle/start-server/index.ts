import type { FastifyInstance } from 'fastify';
import { ConfigError } from '../../env/config-error/index.ts';
import { EXIT_FAILURE } from '../exit-codes/index.ts';
import { disconnectSafely } from '../shutdown/index.ts';
import type { ListenAddress, ShutdownDeps, ShutdownHandler } from '../../types.ts';

const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;
export const START_FAILED_MESSAGE = 'failed to start server';

function exitOnConfigError(error: unknown): never {
  if (!(error instanceof ConfigError)) throw error;
  // The logger is not built yet: its level itself comes from the config.
  console.error(error.message);
  return process.exit(EXIT_FAILURE);
}

/** Returns the loaded config; on a ConfigError prints its message and exits 1. */
export function loadConfigOrExit<T>(load: () => T): T {
  try {
    return load();
  } catch (error: unknown) {
    return exitOnConfigError(error);
  }
}

export function handleShutdownSignals(handler: ShutdownHandler): void {
  for (const signal of SHUTDOWN_SIGNALS) process.on(signal, (received) => void handler(received));
}

/** Starts listening; on failure logs the error, disconnects the cache, then the database (each failure logged), and exits 1. */
export async function listenOrExit(app: FastifyInstance, deps: ShutdownDeps, address: ListenAddress): Promise<void> {
  try {
    await app.listen({ port: address.port, host: address.host });
  } catch (error: unknown) {
    app.log.error({ err: error }, START_FAILED_MESSAGE);
    await disconnectSafely(deps);
    process.exit(EXIT_FAILURE);
  }
}
