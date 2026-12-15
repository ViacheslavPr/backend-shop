import { describe, expect, it } from 'vitest';
import { deferred } from '../../testing/deferred/index.ts';
import type { Deferred } from '../../testing/types.ts';
import { singleFlight } from './index.ts';

const CONCURRENT_CALLERS = 10;

/** An operation that counts its runs; each run waits on a gate of its own that the test settles. */
function gatedOperation(): { readonly run: () => Promise<string>; readonly gates: Deferred<string>[] } {
  const gates: Deferred<string>[] = [];
  const run = async (): Promise<string> => {
    const gate = deferred<string>();
    gates.push(gate);
    return gate.promise;
  };
  return { run, gates };
}

function callConcurrently(call: () => Promise<string>): Promise<PromiseSettledResult<string>[]> {
  return Promise.allSettled(Array.from({ length: CONCURRENT_CALLERS }, call));
}

describe('singleFlight', () => {
  it('runs the operation once for every caller that arrives while it is in flight, and gives each the same value', async () => {
    // Arrange
    const operation = gatedOperation();
    const call = singleFlight(operation.run);
    const results = callConcurrently(call);
    expect(operation.gates).toHaveLength(1);

    // Act
    operation.gates[0]?.resolve('first');

    // Assert
    expect(await results).toEqual(
      Array.from({ length: CONCURRENT_CALLERS }, () => ({ status: 'fulfilled', value: 'first' })),
    );
    expect(operation.gates).toHaveLength(1);
  });

  it('starts a fresh run for the first call after the run settled: nothing is kept past settling', async () => {
    // Arrange
    const operation = gatedOperation();
    const call = singleFlight(operation.run);
    const first = call();
    expect(operation.gates).toHaveLength(1);
    operation.gates[0]?.resolve('first');
    await first;

    // Act
    const second = call();
    expect(operation.gates).toHaveLength(2);
    operation.gates[1]?.resolve('second');

    // Assert
    await expect(second).resolves.toBe('second');
    expect(operation.gates).toHaveLength(2);
  });

  it('gives every caller of a run that rejects the same error, and the next call runs again', async () => {
    // Arrange
    const operation = gatedOperation();
    const call = singleFlight(operation.run);
    const failure = new Error('check failed');
    const results = callConcurrently(call);
    expect(operation.gates).toHaveLength(1);

    // Act
    operation.gates[0]?.reject(failure);
    const settled = await results;
    const retry = call();
    expect(operation.gates).toHaveLength(2);
    operation.gates[1]?.resolve('recovered');

    // Assert
    expect(settled).toEqual(
      Array.from({ length: CONCURRENT_CALLERS }, () => ({ status: 'rejected', reason: failure })),
    );
    for (const result of settled) {
      expect(result.status === 'rejected' ? result.reason : result).toBe(failure);
    }
    await expect(retry).resolves.toBe('recovered');
    expect(operation.gates).toHaveLength(2);
  });

  it('an operation that throws before returning a promise fails only its own call and leaves nothing in flight', async () => {
    // Arrange
    const failure = new Error('thrown synchronously');
    let operation: () => Promise<string> = () => {
      throw failure;
    };
    const call = singleFlight(() => operation());

    // Act
    const first = call();
    operation = async () => 'second';
    const second = call();

    // Assert
    await expect(first).rejects.toBe(failure);
    await expect(second).resolves.toBe('second');
  });
});
