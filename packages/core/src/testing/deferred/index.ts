import type { Deferred } from '../types.ts';

/** A promise plus its resolve and reject (Promise.withResolvers is not in the ES2023 lib of tsconfig.base). */
export function deferred<T = void>(): Deferred<T> {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}
