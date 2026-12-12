import { describe, expect, it } from 'vitest';
import { readField } from './index.ts';

describe('readField', () => {
  it('follows a nested path to its value', () => {
    // Arrange
    const source = { meta: { driverAdapterError: { cause: { kind: 'ConnectionClosed' } } } };

    // Act
    const kind = readField(source, 'meta', 'driverAdapterError', 'cause', 'kind');

    // Assert
    expect(kind).toBe('ConnectionClosed');
  });

  it('reads a field of an Error, own or inherited', () => {
    // Arrange
    const error = Object.assign(new Error('boom'), { code: 'P1001' });

    // Act + Assert
    expect(readField(error, 'code')).toBe('P1001');
    expect(readField(error, 'message')).toBe('boom');
  });

  it.each([
    ['a missing key', { meta: {} }],
    ['a step that is null', { meta: null }],
    ['a step that is a string', { meta: 'driverAdapterError' }],
    ['a step that is a number', { meta: 1 }],
    ['an undefined source', undefined],
    ['a null source', null],
  ])('returns undefined for %s', (_name, source) => {
    // Act + Assert
    expect(readField(source, 'meta', 'driverAdapterError')).toBeUndefined();
  });
});
