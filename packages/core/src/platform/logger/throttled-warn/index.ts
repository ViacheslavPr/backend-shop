import type { ThrottledWarnOptions, WarnLog } from '../types.ts';

/**
 * A warning that is logged at most once per `intervalMs`: a dependency that fails on every request would otherwise
 * write one line per request. Each logged line counts, as `suppressed`, the calls dropped since the previous one.
 */
export function throttledWarn(log: WarnLog, options: ThrottledWarnOptions): (context: object) => void {
  let lastLoggedAt = Number.NEGATIVE_INFINITY;
  let suppressed = 0;
  return (context) => {
    const now = options.now();
    if (now - lastLoggedAt < options.intervalMs) {
      suppressed += 1;
      return;
    }
    log.warn({ ...context, suppressed }, options.message);
    lastLoggedAt = now;
    suppressed = 0;
  };
}
