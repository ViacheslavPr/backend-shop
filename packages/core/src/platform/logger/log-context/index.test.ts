import { setImmediate as nextTurn } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { currentLogContext, currentRequestId, REQUEST_ID_LOG_KEY, runWithLogContext } from './index.ts';

describe('REQUEST_ID_LOG_KEY', () => {
  it('is requestId: the literal is pinned here once, other tests take it from the code', () => {
    expect(REQUEST_ID_LOG_KEY).toBe('requestId');
  });
});

describe('outside any context', () => {
  it('has an empty context and no request id', () => {
    expect(currentLogContext()).toEqual({});
    expect(currentRequestId()).toBeNull();
  });
});

describe('runWithLogContext', () => {
  it('returns what the callback returns and exposes the context inside it', () => {
    const seen = runWithLogContext({ requestId: 'r-1', eventId: 'e-1' }, () => ({
      context: currentLogContext(),
      requestId: currentRequestId(),
    }));

    expect(seen).toEqual({ context: { requestId: 'r-1', eventId: 'e-1' }, requestId: 'r-1' });
    expect(currentLogContext()).toEqual({});
  });

  it('keeps the context across awaits and timers started inside it', async () => {
    const seen = await runWithLogContext({ requestId: 'r-async' }, async () => {
      await nextTurn();
      const afterTurn = currentRequestId();
      const inTimer = await new Promise<string | null>((resolve) => {
        setTimeout(() => resolve(currentRequestId()), 1);
      });
      return [afterTurn, inTimer];
    });

    expect(seen).toEqual(['r-async', 'r-async']);
  });

  it('keeps two concurrent contexts apart', async () => {
    const readAfterTurns = async (turns: number): Promise<string | null> => {
      for (let turn = 0; turn < turns; turn += 1) {
        await nextTurn();
      }
      return currentRequestId();
    };

    const [first, second] = await Promise.all([
      runWithLogContext({ requestId: 'first' }, async () => readAfterTurns(3)),
      runWithLogContext({ requestId: 'second' }, async () => readAfterTurns(1)),
    ]);

    expect([first, second]).toEqual(['first', 'second']);
  });

  it('an inner context replaces the outer one inside it only', () => {
    const seen = runWithLogContext({ requestId: 'outer' }, () => {
      const inner = runWithLogContext({ eventId: 'e-2' }, () => currentLogContext());
      return { inner, outer: currentLogContext() };
    });

    expect(seen).toEqual({ inner: { eventId: 'e-2' }, outer: { requestId: 'outer' } });
  });

  it('reports no request id for a context with only an event id', () => {
    expect(runWithLogContext({ eventId: 'e-3' }, () => currentRequestId())).toBeNull();
  });
});
