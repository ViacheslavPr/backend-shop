const POLL_INTERVAL_MS = 20;

export interface WaitUntilOptions {
  readonly timeoutMs: number;
  readonly what: string;
}

// Polls `check` every 20 ms until it returns true; fails with `what` at the deadline.
export async function waitUntil(check: () => Promise<boolean>, options: WaitUntilOptions): Promise<void> {
  const deadline = Date.now() + options.timeoutMs;
  while (!(await check())) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out after ${options.timeoutMs} ms waiting for ${options.what}`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}
