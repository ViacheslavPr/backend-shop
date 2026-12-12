import { describe, expect, it } from 'vitest';
import { ConfigError } from './index.ts';

describe('ConfigError', () => {
  it('is an Error carrying the given message', () => {
    const error = new ConfigError('boom');

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('ConfigError');
    expect(error.message).toBe('boom');
  });
});
