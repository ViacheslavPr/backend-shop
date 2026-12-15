import { setTimeout as sleep } from 'node:timers/promises';

/** The rejection reason of a settled contender; a fulfilled (or missing) result fails the test. */
export function rejectionReason<T>(result: PromiseSettledResult<T> | undefined): unknown {
  if (result?.status !== 'rejected') {
    throw new Error(`Expected a rejected contender, got ${result?.status ?? 'nothing'}`);
  }
  return result.reason;
}

/** The value of a settled contender; a rejected (or missing) result fails the test with its reason. */
export function fulfilledValue<T>(result: PromiseSettledResult<T> | undefined): T {
  if (result?.status !== 'fulfilled') {
    throw new Error(`Expected a fulfilled contender, got ${result?.status ?? 'nothing'}`, { cause: result });
  }
  return result.value;
}

/** The fulfilled values among settled contenders, in order. */
export function fulfilled<T>(results: readonly PromiseSettledResult<T>[]): T[] {
  return results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
}

/** The rejection reasons among settled contenders, in order. */
export function rejections<T>(results: readonly PromiseSettledResult<T>[]): unknown[] {
  return results.flatMap((result): unknown[] => (result.status === 'rejected' ? [result.reason] : []));
}

async function settledMarker<T>(promise: Promise<T>): Promise<'settled'> {
  await Promise.allSettled([promise]);
  return 'settled';
}

/** 'settled' if `promise` settles within `ms`, else 'still pending' (the promise itself is left to the caller). */
export async function settlesWithin<T>(promise: Promise<T>, ms: number): Promise<'settled' | 'still pending'> {
  return Promise.race([settledMarker(promise), sleep(ms, 'still pending' as const, { ref: false })]);
}
