import { spawn } from 'node:child_process';
import type { ServiceExit, ServiceProcess, ServiceProcessOptions } from '../../platform/http/types.ts';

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
