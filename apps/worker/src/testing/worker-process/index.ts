import { fileURLToPath } from 'node:url';
import { hasExited, testRedisUrl } from '@orders/core/testing';
import { testDatabaseUrl } from '@orders/core/testing';
import { TEST_PROCESS_WAIT_MS, createTracker, killIfRunning, parseLogLines, startServiceProcess, waitUntil, withTimeout } from '@orders/core/testing';
import type { LogLine, ServiceProcess } from '@orders/core/testing';
import { STARTED_MESSAGE } from '../../shared/service/index.ts';

type ServiceExit = Awaited<ServiceProcess['exited']>;

const PACKAGE_DIR = fileURLToPath(new URL('../../..', import.meta.url));
const ENTRY = 'src/main.ts';

const processes = createTracker(killIfRunning);

/** Spawns src/main.ts against orders_test and Redis DB 15; `env` overrides or extends the defaults. */
export function startWorker(env: Readonly<Record<string, string>> = {}): ServiceProcess {
  const running = startServiceProcess({
    cwd: PACKAGE_DIR,
    entry: ENTRY,
    env: { DATABASE_URL: testDatabaseUrl, REDIS_URL: testRedisUrl, POLL_INTERVAL_MS: '100', LOG_LEVEL: 'info', ...env },
  });
  return processes.track(running);
}

/** Spawns the worker without DATABASE_URL (the child sees only the given env). */
export function startWorkerWithoutDatabaseUrl(): ServiceProcess {
  const running = startServiceProcess({
    cwd: PACKAGE_DIR,
    entry: ENTRY,
    env: { REDIS_URL: testRedisUrl, POLL_INTERVAL_MS: '100' },
  });
  return processes.track(running);
}

export function killStartedWorkers(): void {
  processes.releaseAll();
}

export function outputLines(running: ServiceProcess): LogLine[] {
  return parseLogLines(running.output());
}

export function linesWithMessage(running: ServiceProcess, msg: string): LogLine[] {
  return outputLines(running).filter((line) => line['msg'] === msg);
}

/** Polls the process output until `predicate` holds for its JSON log lines; fails early if the process exits first. */
export async function waitForLines(
  running: ServiceProcess,
  predicate: (lines: LogLine[]) => boolean,
  what: string,
  timeoutMs: number = TEST_PROCESS_WAIT_MS,
): Promise<void> {
  await waitUntil(
    () => {
      if (predicate(outputLines(running))) return true;
      if (hasExited(running)) throw new Error(`worker exited while waiting for ${what}; output:\n${running.output()}`);
      return false;
    },
    { timeoutMs, what, timeoutError: () => new Error(`timed out waiting for ${what}; output:\n${running.output()}`) },
  );
}

export async function waitForReady(running: ServiceProcess): Promise<void> {
  await waitForLines(running, (lines) => lines.some((line) => line['msg'] === STARTED_MESSAGE), STARTED_MESSAGE);
}

/** Resolves the exit, or fails with the output if the process is still alive after `timeoutMs`. */
export async function exitWithin(running: ServiceProcess, timeoutMs: number, what: string): Promise<ServiceExit> {
  return withTimeout(running.exited, timeoutMs, () => new Error(`worker did not exit: ${what}; output:\n${running.output()}`));
}

async function exitedState(running: ServiceProcess): Promise<'exited'> {
  await running.exited;
  return 'exited';
}

/** 'exited' if the process exits within `ms`, otherwise 'running'. */
export async function stateAfter(running: ServiceProcess, ms: number): Promise<'exited' | 'running'> {
  let timer: NodeJS.Timeout | undefined;
  const pause = new Promise<'running'>((resolve) => {
    timer = setTimeout(() => resolve('running'), ms);
  });
  try {
    return await Promise.race([exitedState(running), pause]);
  } finally {
    clearTimeout(timer);
  }
}
