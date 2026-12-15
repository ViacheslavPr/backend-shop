import { describe, expect, it } from 'vitest';
import { jsonKeyPaths } from './index.ts';

describe('jsonKeyPaths', () => {
  it('finds a key at every depth, inside objects and arrays, as escaped JSON pointers', () => {
    const value = {
      $id: 'root',
      paths: { '/orders/{id}': { get: { parameters: [{ schema: { $id: 'deep' } }] } } },
      list: [[{ $id: 1 }]],
    };

    expect(jsonKeyPaths(value, '$id')).toEqual([
      '/$id',
      '/paths/~1orders~1{id}/get/parameters/0/schema/$id',
      '/list/0/0/$id',
    ]);
  });

  it('ignores string values equal to the key and keys that only contain it', () => {
    const value = { name: '$defs', $defsExtra: {}, items: ['$defs'] };

    expect(jsonKeyPaths(value, '$defs')).toEqual([]);
  });

  it.each([[null], [undefined], ['$schema'], [42], [[]], [{}]])('returns no paths for %j', (value) => {
    expect(jsonKeyPaths(value, '$schema')).toEqual([]);
  });
});
