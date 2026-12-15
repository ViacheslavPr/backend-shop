import { describe, expect, it } from 'vitest';
import { expectedSha256Hex } from '../../../../testing/sha256-hex-oracle/index.ts';
import { computeProductRequestHash } from './index.ts';

describe('computeProductRequestHash', () => {
  it('is the hex SHA-256 of JSON {name, priceMinor} in that key order', () => {
    // Act + Assert
    expect(computeProductRequestHash({ name: 'Keyboard', priceMinor: 7_990 })).toBe(
      expectedSha256Hex('{"name":"Keyboard","priceMinor":7990}'),
    );
  });

  it('ignores the key order and any extra field of the input (the idempotency key itself included)', () => {
    // Arrange: a create-product input, key included, with its fields in another order
    const input = { priceMinor: 7_990, name: 'Keyboard', idempotencyKey: 'k-1' };

    // Act
    const hash = computeProductRequestHash(input);

    // Assert
    expect(hash).toBe(computeProductRequestHash({ name: 'Keyboard', priceMinor: 7_990 }));
  });

  it.each([
    ['another name', { name: 'Keyboard ', priceMinor: 7_990 }],
    ['another price', { name: 'Keyboard', priceMinor: 7_991 }],
  ])('differs for %s', (_case, other) => {
    // Act + Assert
    expect(computeProductRequestHash(other)).not.toBe(
      computeProductRequestHash({ name: 'Keyboard', priceMinor: 7_990 }),
    );
  });
});
