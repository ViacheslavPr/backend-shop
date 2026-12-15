import { TEST_POLL_MS } from '../timeouts/index.ts';
import type { WaitUntilOptions } from '../types.ts';

function timeoutErrorOf(options: WaitUntilOptions): Error {
  return (
    options.timeoutError?.() ?? new Error(`timed out after ${String(options.timeoutMs)} ms waiting for ${options.what}`)
  );
}

/**
 * Calls `attempt` every TEST_POLL_MS until it returns a value other than undefined, and returns that value. At the
 * deadline it throws `timeoutError()` if given, otherwise "timed out after <timeoutMs> ms waiting for <what>".
 */
export async function pollFor<T>(
  attempt: () => T | undefined | Promise<T | undefined>,
  options: WaitUntilOptions,
): Promise<T> {
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    const value = await attempt();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw timeoutErrorOf(options);
    await new Promise<void>((resolve) => setTimeout(resolve, TEST_POLL_MS));
  }
}

/** {@link pollFor} for a condition: resolves once `check` returns true. */
export async function waitUntil(check: () => boolean | Promise<boolean>, options: WaitUntilOptions): Promise<void> {
  await pollFor(async () => ((await check()) ? true : undefined), options);
}
