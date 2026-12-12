import type { ServiceExit, ServiceProcess } from '../../types.ts';
import { OK } from '../../../platform/http/request/status/index.ts';
import { TEST_PROCESS_WAIT_MS } from '../../timeouts/index.ts';

/** Slower than TEST_POLL_MS: each poll is an HTTP request to a process that is still booting. */
const HEALTH_POLL_MS = 200;

async function sleepThenNull(ms: number): Promise<null> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  return null;
}

async function exitedWithin(running: ServiceProcess, ms: number): Promise<ServiceExit | null> {
  return Promise.race([running.exited, sleepThenNull(ms)]);
}

async function fetchHealth(port: number): Promise<Response | null> {
  try {
    return await fetch(`http://127.0.0.1:${port}/health`);
  } catch {
    return null; // not listening yet
  }
}

async function probeHealth(port: number): Promise<Response | null> {
  const response = await fetchHealth(port);
  return response?.status === OK ? response : null;
}

async function pollOnce(running: ServiceProcess, port: number): Promise<Response | null> {
  const early = await exitedWithin(running, HEALTH_POLL_MS);
  if (early !== null) throw new Error(`process exited early (${String(early.code)}): ${running.output()}`);
  return probeHealth(port);
}

/** Polls GET /health until it answers 200; fails fast if the process exits first. */
export async function waitForHealth(running: ServiceProcess, port: number): Promise<Response> {
  const deadline = Date.now() + TEST_PROCESS_WAIT_MS;
  while (Date.now() < deadline) {
    const response = await pollOnce(running, port);
    if (response !== null) return response;
  }
  throw new Error(`/health not ready: ${running.output()}`);
}
