import type { Deferred } from '../types.ts';

/** A promise plus its resolve and reject (Promise.withResolvers is not in the ES2023 lib of tsconfig.base). */
export function deferred<T = void>(): Deferred<T> {
  let resolveDeferred: (value: T) => void = () => undefined;
  let rejectDeferred: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveDeferred = resolve;
    rejectDeferred = reject;
  });
  return { promise, resolve: resolveDeferred, reject: rejectDeferred };
}
