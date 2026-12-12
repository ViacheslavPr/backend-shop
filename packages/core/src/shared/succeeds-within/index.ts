// A probe asks only "did it work?": the failure itself is the answer, so it becomes false instead of a rejection.
// Awaiting here also catches the late rejection of an operation the timer has already abandoned.
async function succeeds(operation: () => Promise<unknown>): Promise<boolean> {
  try {
    await operation();
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the operation resolves within `timeoutMs`. Never rejects and never waits longer than the timeout: a client
 * that has no timeout of its own (or queues commands while offline) is cut off here. The timer is always cleared.
 */
export async function succeedsWithin(operation: () => Promise<unknown>, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<boolean>((resolve) => {
    timer = setTimeout(resolve, timeoutMs, false);
  });
  try {
    return await Promise.race([succeeds(operation), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}
