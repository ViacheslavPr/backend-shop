/**
 * Resolves with `promise`, or rejects after `ms` with "timeout waiting for <what>" (or with `what()` when it is a
 * function, to report state such as process output); the timer never outlives the call.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, what: string | (() => Error)): Promise<T> {
  const timeoutError = typeof what === 'string' ? () => new Error(`timeout waiting for ${what}`) : what;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(timeoutError()), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
