import { startTimer } from '../../../logger/duration/index.ts';
import { EXIT_FAILURE, EXIT_SUCCESS } from '../exit-codes/index.ts';
import type { ExitGuard, ShutdownDeps, ShutdownHandler, ShutdownLog } from '../../types.ts';

export const SHUTTING_DOWN_MESSAGE = 'shutting down';
export const SHUTDOWN_COMPLETE_MESSAGE = 'shutdown complete';
export const FORCED_EXIT_MESSAGE = 'forcing exit before shutdown completed';
export const CLOSE_FAILED_MESSAGE = 'failed to close server';
export const CACHE_DISCONNECT_FAILED_MESSAGE = 'failed to disconnect cache';
export const DATABASE_DISCONNECT_FAILED_MESSAGE = 'failed to disconnect database';
const TIMEOUT_REASON = 'shutdown timeout';

/** Runs one shutdown step, logs its failure (a synchronous throw included) and reports whether it succeeded. */
async function runStep(step: () => Promise<void>, log: ShutdownLog, failureMessage: string): Promise<boolean> {
  try {
    await step();
    return true;
  } catch (error: unknown) {
    log.error({ err: error }, failureMessage);
    return false;
  }
}

/** Disconnects the cache, then the database, even if the cache failed; a failure is logged, never thrown. */
export async function disconnectSafely(
  deps: Pick<ShutdownDeps, 'disconnectCache' | 'disconnectDatabase' | 'log'>,
): Promise<boolean> {
  const isCacheDisconnected = await runStep(deps.disconnectCache, deps.log, CACHE_DISCONNECT_FAILED_MESSAGE);
  const isDatabaseDisconnected = await runStep(deps.disconnectDatabase, deps.log, DATABASE_DISCONNECT_FAILED_MESSAGE);
  return isCacheDisconnected && isDatabaseDisconnected;
}

/** Closes the app, always disconnects the cache and the database, and returns the process exit code. */
async function closeResources(deps: ShutdownDeps): Promise<number> {
  const isClosed = await runStep(deps.closeApp, deps.log, CLOSE_FAILED_MESSAGE);
  const isDisconnected = await disconnectSafely(deps);
  return isClosed && isDisconnected ? EXIT_SUCCESS : EXIT_FAILURE;
}

// The timeout, a second signal and the normal completion race each other: only the first one exits.
function createExitGuard(deps: Pick<ShutdownDeps, 'exit' | 'log'>): ExitGuard {
  let hasExited = false;
  const exit = (code: number): void => {
    if (hasExited) return;
    hasExited = true;
    deps.exit(code);
  };
  const force = (reason: string): void => {
    if (hasExited) return;
    deps.log.error({ reason }, FORCED_EXIT_MESSAGE);
    exit(EXIT_FAILURE);
  };
  return { exit, force };
}

export function createShutdownHandler(deps: ShutdownDeps): ShutdownHandler {
  const guard = createExitGuard(deps);
  let isShuttingDown = false;
  return async (signal) => {
    // A second signal means the operator does not want to wait for a graceful shutdown.
    if (isShuttingDown) {
      guard.force(`second ${signal}`);
      return;
    }
    isShuttingDown = true;
    deps.log.info({ signal }, SHUTTING_DOWN_MESSAGE);
    const elapsedMs = startTimer();
    // unref: the timer alone must not keep the process alive once everything has closed.
    setTimeout(() => guard.force(TIMEOUT_REASON), deps.timeoutMs).unref();
    const exitCode = await closeResources(deps);
    deps.log.info({ signal, exitCode, durationMs: elapsedMs() }, SHUTDOWN_COMPLETE_MESSAGE);
    guard.exit(exitCode);
  };
}
