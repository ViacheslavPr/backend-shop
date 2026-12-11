import { fileURLToPath } from 'node:url';
import { testRedisUrl } from '@orders/cache/testing';
import { testDatabaseUrl } from '@orders/database/testing';
import { parseLogLines, startServiceProcess } from '@orders/http-kit/testing';
import type { LogLine, ServiceProcess } from '@orders/http-kit/testing';

type ServiceExit = Awaited<ServiceProcess['exited']>;

const PACKAGE_DIR = fileURLToPath(new URL('../..', import.meta.url));
const ENTRY = 'src/main.ts';
const WAIT_POLL_MS = 20;
const DEFAULT_WAIT_MS = 15_000;

export const READY_MESSAGE = 'worker started';

const started: ServiceProcess[] = [];

/** Spawns src/main.ts against orders_test and Redis DB 15; `env` overrides or extends the defaults. */
export function startWorker(env: Readonly<Record<string, string>> = {}): ServiceProcess {
  const running = startServiceProcess({
    cwd: PACKAGE_DIR,
    entry: ENTRY,
    env: { DATABASE_URL: testDatabaseUrl, REDIS_URL: testRedisUrl, POLL_INTERVAL_MS: '100', LOG_LEVEL: 'info', ...env },
  });
  started.push(running);
  return running;
}

/** Spawns the worker without DATABASE_URL (the child sees only the given env). */
export function startWorkerWithoutDatabaseUrl(): ServiceProcess {
  const running = startServiceProcess({
    cwd: PACKAGE_DIR,
    entry: ENTRY,
    env: { REDIS_URL: testRedisUrl, POLL_INTERVAL_MS: '100' },
  });
  started.push(running);
  return running;
}

export function killStartedWorkers(): void {
  for (const running of started.splice(0)) {
    if (running.child.exitCode === null && running.child.signalCode === null) running.child.kill('SIGKILL');
  }
}

export function outputLines(running: ServiceProcess): LogLine[] {
  return parseLogLines(running.output());
}

export function linesWithMessage(running: ServiceProcess, msg: string): LogLine[] {
  return outputLines(running).filter((line) => line['msg'] === msg);
}

function hasExited(running: ServiceProcess): boolean {
  return running.child.exitCode !== null || running.child.signalCode !== null;
}

/** Polls the process output until `predicate` holds for its JSON log lines; fails early if the process exits first. */
export async function waitForLines(
  running: ServiceProcess,
  predicate: (lines: LogLine[]) => boolean,
  what: string,
  timeoutMs: number = DEFAULT_WAIT_MS,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate(outputLines(running))) {
    if (hasExited(running)) throw new Error(`worker exited while waiting for ${what}; output:\n${running.output()}`);
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}; output:\n${running.output()}`);
    await new Promise<void>((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
}

export async function waitForReady(running: ServiceProcess): Promise<void> {
  await waitForLines(running, (lines) => lines.some((line) => line['msg'] === READY_MESSAGE), READY_MESSAGE);
}

/** Resolves the exit, or fails with the output if the process is still alive after `timeoutMs`. */
export async function exitWithin(running: ServiceProcess, timeoutMs: number, what: string): Promise<ServiceExit> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`worker did not exit: ${what}; output:\n${running.output()}`)), timeoutMs);
  });
  try {
    return await Promise.race([running.exited, timeout]);
  } finally {
    clearTimeout(timer);
  }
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
