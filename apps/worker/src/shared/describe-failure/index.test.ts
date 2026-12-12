import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { waitForRedisReady } from '@orders/core/testing';
import { NON_ERROR_NAME } from '@orders/core';
import { LAST_ERROR_MAX_LENGTH, describeFailure } from './index.ts';
import { buildTestWorker } from '../../testing/build-test-worker/index.ts';

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error: unknown) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

function prototypeless(): unknown {
  return Object.create(null);
}

class CustomFailure extends Error {
  override name = 'CustomFailure';
}

describe('describeFailure format', () => {
  it.each([
    { label: 'Error', error: new Error('boom'), expected: 'Error: boom' },
    { label: 'TypeError', error: new TypeError('bad type'), expected: 'TypeError: bad type' },
    { label: 'custom Error subclass', error: new CustomFailure('custom'), expected: 'CustomFailure: custom' },
    { label: 'empty message', error: new Error(''), expected: 'Error: ' },
  ])('describes $label as "<name>: <message>"', ({ error, expected }) => {
    // Act
    const text = describeFailure(error);

    // Assert
    expect(text).toBe(expected);
  });

  it.each([
    { label: 'string', value: 'x', expected: `${NON_ERROR_NAME}: x` },
    { label: 'number', value: 42, expected: `${NON_ERROR_NAME}: 42` },
    { label: 'null', value: null, expected: `${NON_ERROR_NAME}: null` },
    { label: 'undefined', value: undefined, expected: `${NON_ERROR_NAME}: undefined` },
    { label: 'plain object', value: { a: 1 }, expected: `${NON_ERROR_NAME}: [object Object]` },
  ])('describes a thrown $label as NonError', ({ value, expected }) => {
    // Act
    const text = describeFailure(value);

    // Assert
    expect(text).toBe(expected);
  });

  it('does not include the stack', () => {
    // Arrange
    const error = new Error('boom');

    // Act
    const text = describeFailure(error);

    // Assert
    expect(error.stack).toContain('describe-failure/index.test.ts');
    expect(text).toBe('Error: boom');
  });
});

describe('describeFailure single line', () => {
  it.each([
    { label: 'one line feed', message: 'a\nb', expected: 'Error: a b' },
    { label: 'two separate line feeds', message: 'a\nb\nc', expected: 'Error: a b c' },
  ])('replaces line breaks with spaces ($label)', ({ message, expected }) => {
    // Act
    const text = describeFailure(new Error(message));

    // Assert
    expect(text).toBe(expected);
  });

  it('replaces line breaks in a non-Error value too', () => {
    // Act
    const text = describeFailure('a\nb');

    // Assert
    expect(text).toBe(`${NON_ERROR_NAME}: a b`);
  });
});

describe('describeFailure unprintable values', () => {
  it.each([
    { label: 'an object without a prototype', value: prototypeless() },
    {
      label: 'an object whose toString throws',
      value: {
        toString: (): string => {
          throw new Error('toString exploded');
        },
      },
    },
  ])('describes $label as NonError: <unprintable> without throwing', ({ value }) => {
    // Act
    const text = describeFailure(value);

    // Assert
    expect(text).toBe(`${NON_ERROR_NAME}: <unprintable>`);
  });
});

describe('describeFailure errors with throwing accessors', () => {
  function withThrowingGetter(property: 'message' | 'name'): Error {
    const error = new Error('boom');
    Object.defineProperty(error, property, {
      get: (): string => {
        throw new Error(`${property} getter exploded`);
      },
    });
    return error;
  }

  it.each(['message', 'name'] as const)('does not throw when the %s getter throws', (property) => {
    // Act
    const text = describeFailure(withThrowingGetter(property));

    // Assert
    expect(text).toBe(`${NON_ERROR_NAME}: <unprintable>`);
  });
});

describe('describeFailure length limit', () => {
  const PREFIX = 'Error: ';

  it('LAST_ERROR_MAX_LENGTH is 500 characters', () => {
    expect(LAST_ERROR_MAX_LENGTH).toBe(500);
  });

  it('keeps a text of exactly 500 characters whole (last valid)', () => {
    // Arrange
    const message = 'y'.repeat(LAST_ERROR_MAX_LENGTH - PREFIX.length);

    // Act
    const text = describeFailure(new Error(message));

    // Assert
    expect(text).toBe(`${PREFIX}${message}`);
    expect(text).toHaveLength(LAST_ERROR_MAX_LENGTH);
  });

  it('cuts a text of 501 characters to its first 500 (first invalid)', () => {
    // Arrange
    const message = 'y'.repeat(LAST_ERROR_MAX_LENGTH - PREFIX.length) + 'Z';

    // Act
    const text = describeFailure(new Error(message));

    // Assert
    expect(text).toBe(`${PREFIX}${'y'.repeat(LAST_ERROR_MAX_LENGTH - PREFIX.length)}`);
    expect(text).toHaveLength(LAST_ERROR_MAX_LENGTH);
  });

  it('cuts a 2000-character message to exactly 500 characters', () => {
    // Act
    const text = describeFailure(new Error('m'.repeat(2000)));

    // Assert
    expect(text).toBe(`${PREFIX}${'m'.repeat(LAST_ERROR_MAX_LENGTH - PREFIX.length)}`);
    expect(text).toHaveLength(LAST_ERROR_MAX_LENGTH);
  });

  it('cuts a long non-Error value to 500 characters', () => {
    // Act
    const text = describeFailure('s'.repeat(2000));

    // Assert
    expect(text).toBe(`${NON_ERROR_NAME}: ${'s'.repeat(LAST_ERROR_MAX_LENGTH - `${NON_ERROR_NAME}: `.length)}`);
  });

  it('does not split an emoji that straddles the cut: the result stays well-formed', () => {
    // Arrange: "Error: " (7) + 492 chars = 499, the emoji takes UTF-16 units 499 and 500
    const message = `${'a'.repeat(492)}😀tail`;

    // Act
    const text = describeFailure(new Error(message));

    // Assert
    expect(text).not.toMatch(/[\uD800-\uDFFF]/u); // no lone surrogate (isWellFormed is not in the configured lib)
    expect(text.length).toBeLessThanOrEqual(LAST_ERROR_MAX_LENGTH);
    expect(text).toBe(`${PREFIX}${'a'.repeat(492)}`);
  });

  it('keeps an emoji that fits entirely before the cut', () => {
    // Arrange: "Error: " (7) + 491 chars = 498, the emoji ends exactly at 500
    const message = `${'a'.repeat(491)}😀tail`;

    // Act
    const text = describeFailure(new Error(message));

    // Assert
    expect(text).toBe(`${PREFIX}${'a'.repeat(491)}😀`);
    expect(text).toHaveLength(LAST_ERROR_MAX_LENGTH);
  });

  it('applies the line-break replacement before the cut', () => {
    // Act
    const text = describeFailure(new Error(`${'a\n'.repeat(400)}`));

    // Assert
    expect(text).toBe(`${PREFIX}${'a '.repeat(400)}`.slice(0, LAST_ERROR_MAX_LENGTH));
    expect(text).not.toContain('\n');
  });
});

describe('describeFailure with a real ioredis error', () => {
  const worker = buildTestWorker();

  beforeAll(async () => {
    await waitForRedisReady(worker.redis);
  });

  afterAll(async () => {
    await worker.close();
  });

  it('carries neither the command arguments nor the stack of a ReplyError', async () => {
    // Arrange
    await worker.redis.set('worker-test:describe-failure', 'a string');
    const failure = await rejectionOf(worker.redis.lpush('worker-test:describe-failure', 'secret-arg-value'));

    // Act
    const text = describeFailure(failure);

    // Assert: the raw error does hold the arguments, the description does not
    expect(failure).toHaveProperty('command');
    expect(JSON.stringify(failure)).toContain('secret-arg-value');
    expect(text).toBe('ReplyError: WRONGTYPE Operation against a key holding the wrong kind of value');
    await worker.redis.del('worker-test:describe-failure');
  });
});
