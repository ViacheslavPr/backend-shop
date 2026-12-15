import { describe, expect, it } from 'vitest';
import { NON_ERROR_NAME, toLoggableError } from './index.ts';

describe('toLoggableError', () => {
  it('names a thrown non-Error "NonError" (the literal is pinned here once; the worker imports it)', () => {
    expect(NON_ERROR_NAME).toBe('NonError');
    expect(toLoggableError('boom')).toEqual({ name: NON_ERROR_NAME, message: 'boom' });
  });

  it('keeps name, message and a string code of an Error, and nothing else', () => {
    const error = Object.assign(new Error('refused'), {
      code: 'ECONNREFUSED',
      command: { name: 'get', args: ['secret'] },
    });

    expect(toLoggableError(error)).toEqual({ name: 'Error', message: 'refused', code: 'ECONNREFUSED' });
  });

  it('drops a code that is not a string', () => {
    expect(toLoggableError(Object.assign(new TypeError('bad'), { code: 42 }))).toEqual({
      name: 'TypeError',
      message: 'bad',
    });
  });
});
