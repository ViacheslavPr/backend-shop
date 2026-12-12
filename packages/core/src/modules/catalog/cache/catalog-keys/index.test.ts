import { describe, expect, it } from 'vitest';
import { CATALOG_GENERATION_KEY, productKey, productListKey } from './index.ts';
import { INT4_MAX } from '@orders/contracts';

describe('catalog cache keys', () => {
  it('uses the versioned key names from the spec', () => {
    // Assert
    expect(CATALOG_GENERATION_KEY).toBe('orders:v1:products:generation');
    expect(productListKey()).toBe('orders:v1:products:list');
    expect(productKey(42)).toBe('orders:v1:products:42');
  });

  it.each([1, INT4_MAX])('keeps product %i distinct from the list and generation keys', (id) => {
    // Assert
    expect(productKey(id)).toBe(`orders:v1:products:${id}`);
    expect(new Set([productKey(id), productListKey(), CATALOG_GENERATION_KEY]).size).toBe(3);
  });
});
