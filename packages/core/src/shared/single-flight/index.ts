/**
 * Wraps an operation so concurrent callers share one run: a call made while a run is in flight gets that run's
 * outcome (value or error) instead of starting another. Once the run settles the next call starts a fresh one, so
 * nothing is cached past settling. An operation that throws before returning a promise fails only its own call.
 */
export function singleFlight<T>(operation: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | undefined;
  return async () => {
    if (inFlight !== undefined) {
      return inFlight;
    }
    inFlight = operation();
    try {
      return await inFlight;
    } finally {
      inFlight = undefined;
    }
  };
}
