import { spawn } from 'node:child_process';
import type { ServiceExit, ServiceProcess, ServiceProcessOptions } from '../../types.ts';

const DEFAULT_ENTRY = 'src/server.ts';

/** Spawns `node <entry>` (default src/server.ts) in cwd; the child sees only PATH plus the given env, never the parent's. */
export function startServiceProcess(options: ServiceProcessOptions): ServiceProcess {
  const child = spawn(process.execPath, [options.entry ?? DEFAULT_ENTRY], {
    cwd: options.cwd,
    env: { PATH: process.env['PATH'], ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  const collect = (chunk: Buffer): void => {
    output += chunk.toString();
  };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  // 'close' (not 'exit') fires after both streams end, so output() is complete once exited resolves.
  const exited = new Promise<ServiceExit>((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  return { child, output: () => output, exited };
}

/** Whether the spawned process has exited or was killed by a signal. */
export function hasExited(running: ServiceProcess): boolean {
  return running.child.exitCode !== null || running.child.signalCode !== null;
}

/** SIGKILLs a spawned process that is still running; one that already exited is left alone. */
export function killIfRunning(running: ServiceProcess): void {
  if (!hasExited(running)) running.child.kill('SIGKILL');
}
