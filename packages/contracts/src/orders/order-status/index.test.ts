import { describe, expect, expectTypeOf, it } from 'vitest';
import { OrderStatus } from '../../index.ts';
import { issuesOf, parseOk } from '../../testing/issues/index.ts';

describe('OrderStatus', () => {
  it('has exactly CREATED, CONFIRMED, SHIPPED in lifecycle order', () => {
    expect(OrderStatus.options).toEqual(['CREATED', 'CONFIRMED', 'SHIPPED']);
  });

  it.each([['CREATED'], ['CONFIRMED'], ['SHIPPED']])('accepts %s', (status) => {
    expect(parseOk(OrderStatus, status)).toBe(status);
  });

  it.each([['created'], [' CREATED'], ['PAID'], [''], [null], [1]])('rejects %j', (status) => {
    expect(issuesOf(OrderStatus, status)).toEqual([{ code: 'invalid_value', path: [] }]);
  });

  it('infers the union of the three literals', () => {
    expectTypeOf<OrderStatus>().toEqualTypeOf<'CREATED' | 'CONFIRMED' | 'SHIPPED'>();
  });
});
