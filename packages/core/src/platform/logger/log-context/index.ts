import { AsyncLocalStorage } from 'node:async_hooks';
import type { LogContext } from '../types.ts';

/**
 * The one field name of a request id in every log line: Fastify's own request lines (it is the app's
 * requestIdLogLabel), every other line written while a request is served, and the worker's lines about an event that
 * request wrote. `jq 'select(.requestId == "<id>")'` follows one request end to end.
 */
export const REQUEST_ID_LOG_KEY = 'requestId' satisfies keyof LogContext;

const NO_CONTEXT: LogContext = Object.freeze({});

const storage = new AsyncLocalStorage<LogContext>();

/** Runs `run` with `context` as the ambient log context of everything it starts, synchronous or not. */
export function runWithLogContext<T>(context: LogContext, run: () => T): T {
  return storage.run(context, run);
}

/** The ambient log context; empty outside any unit of work. */
export function currentLogContext(): LogContext {
  return storage.getStore() ?? NO_CONTEXT;
}

/** The request id of the ambient context, or null outside a request (and outside an event that came from one). */
export function currentRequestId(): string | null {
  return currentLogContext().requestId ?? null;
}
