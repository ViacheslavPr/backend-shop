import { TEST_POLL_MS } from '@orders/core/testing';

export interface WaitUntilOptions {
  readonly timeoutMs: number;
  readonly what: string;
}

// Polls `check` every TEST_POLL_MS until it returns true; fails with `what` at the deadline.
export async function waitUntil(check: () => Promise<boolean>, options: WaitUntilOptions): Promise<void> {
  const deadline = Date.now() + options.timeoutMs;
  while (!(await check())) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out after ${options.timeoutMs} ms waiting for ${options.what}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, TEST_POLL_MS));
  }
}
