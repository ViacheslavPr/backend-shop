import { describe, expect, it } from 'vitest';
import { UnauthorizedError } from './index.ts';
import { TOKEN_TYPE_BEARER } from '@orders/contracts';

describe('UnauthorizedError class', () => {
  it('is an Error named UnauthorizedError with an undefined challenge by default', () => {
    const error = new UnauthorizedError();

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('UnauthorizedError');
    expect(error.message).toBe('Unauthorized');
    expect(error.challenge).toBeUndefined();
  });

  it('keeps the given challenge readable', () => {
    expect(new UnauthorizedError(TOKEN_TYPE_BEARER).challenge).toBe(TOKEN_TYPE_BEARER);
  });
});
