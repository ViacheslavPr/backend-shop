import { describe, expect, it } from 'vitest';
import {
  ChangeOrderStatusRequest,
  CreateOrderRequest,
  OrderDto,
  OrderItemDto,
  OrderStatusHistoryEntryDto,
} from '../../index.ts';
import { INT4_MAX, issuesOf, parseOk } from '../../testing/issues/index.ts';

function items(count: number, productId = 1, quantity = 1): { productId: number; quantity: number }[] {
  return Array.from({ length: count }, (_unused, index) => ({ productId: productId + index, quantity }));
}

const VALID_ORDER = {
  id: 10,
  userId: 3,
  status: 'CREATED',
  createdAt: '2026-12-09T10:00:00.000Z',
  items: [
    { productId: 1, quantity: 2, unitPriceMinor: 129_900 },
    { productId: 4, quantity: 1, unitPriceMinor: 0 },
  ],
  totalMinor: 259_800,
} as const;

describe('CreateOrderRequest', () => {
  it('accepts a valid request unchanged', () => {
    const input = { items: [{ productId: 7, quantity: 3 }] };

    expect(parseOk(CreateOrderRequest, input)).toEqual(input);
  });

  it.each([
    ['1 item (min)', 1],
    ['50 items (max)', 50],
  ])('accepts %s', (_case, count) => {
    const input = { items: items(count) };

    expect(parseOk(CreateOrderRequest, input)).toEqual(input);
  });

  it.each([
    ['0 items', 0, 'too_small'],
    ['51 items', 51, 'too_big'],
  ])('rejects %s', (_case, count, code) => {
    expect(issuesOf(CreateOrderRequest, { items: items(count) })).toEqual([{ code, path: ['items'] }]);
  });

  it.each([
    ['missing', {}],
    ['null', { items: null }],
    ['an object', { items: { productId: 1, quantity: 1 } }],
  ])('rejects items that are %s', (_case, input) => {
    expect(issuesOf(CreateOrderRequest, input)).toEqual([{ code: 'invalid_type', path: ['items'] }]);
  });

  it.each([
    ['1 (min)', 1],
    ['int4 max', INT4_MAX],
  ])('accepts productId %s', (_case, productId) => {
    expect(parseOk(CreateOrderRequest, { items: [{ productId, quantity: 1 }] }).items).toEqual([
      { productId, quantity: 1 },
    ]);
  });

  it.each([
    ['0', 0, 'too_small'],
    ['-1', -1, 'too_small'],
    ['int4 max + 1', INT4_MAX + 1, 'too_big'],
    ['a float', 1.5, 'invalid_type'],
    ['a numeric string', '1', 'invalid_type'],
  ])('rejects productId %s', (_case, productId, code) => {
    expect(issuesOf(CreateOrderRequest, { items: [{ productId, quantity: 1 }] })).toEqual([
      { code, path: ['items', 0, 'productId'] },
    ]);
  });

  it.each([
    ['1 (min)', 1],
    ['10000 (max)', 10_000],
  ])('accepts quantity %s', (_case, quantity) => {
    expect(parseOk(CreateOrderRequest, { items: [{ productId: 1, quantity }] }).items).toEqual([
      { productId: 1, quantity },
    ]);
  });

  it.each([
    ['0', 0, 'too_small'],
    ['-1', -1, 'too_small'],
    ['10001', 10_001, 'too_big'],
    ['a float', 2.5, 'invalid_type'],
  ])('rejects quantity %s', (_case, quantity, code) => {
    expect(issuesOf(CreateOrderRequest, { items: [{ productId: 1, quantity }] })).toEqual([
      { code, path: ['items', 0, 'quantity'] },
    ]);
  });

  it('reports the index of the invalid item among valid ones', () => {
    const input = { items: [{ productId: 1, quantity: 1 }, { productId: 2, quantity: 1 }, { productId: 3, quantity: 0 }] };

    expect(issuesOf(CreateOrderRequest, input)).toEqual([{ code: 'too_small', path: ['items', 2, 'quantity'] }]);
  });

  it('accepts duplicate productIds (business-logic merges them)', () => {
    const input = { items: [{ productId: 5, quantity: 2 }, { productId: 5, quantity: 3 }] };

    expect(parseOk(CreateOrderRequest, input)).toEqual(input);
  });

  it('accepts every limit at its maximum at once (50 items x quantity 10000 x int4 max productId)', () => {
    const input = { items: items(50, INT4_MAX - 49, 10_000) };

    expect(parseOk(CreateOrderRequest, input)).toEqual(input);
  });
});

describe('OrderItemDto', () => {
  it('accepts a complete item unchanged', () => {
    const item = { productId: 1, quantity: 2, unitPriceMinor: 129_900 };

    expect(parseOk(OrderItemDto, item)).toEqual(item);
  });

  it('rejects a missing unitPriceMinor', () => {
    expect(issuesOf(OrderItemDto, { productId: 1, quantity: 2 })).toEqual([
      { code: 'invalid_type', path: ['unitPriceMinor'] },
    ]);
  });
});

describe('OrderDto', () => {
  it('accepts a complete order unchanged', () => {
    expect(parseOk(OrderDto, VALID_ORDER)).toEqual(VALID_ORDER);
  });

  it.each([['CREATED'], ['CONFIRMED'], ['SHIPPED']])('accepts status %s', (status) => {
    expect(parseOk(OrderDto, { ...VALID_ORDER, status }).status).toBe(status);
  });

  it.each([['PAID'], ['created'], ['']])('rejects status %j', (status) => {
    expect(issuesOf(OrderDto, { ...VALID_ORDER, status })).toEqual([{ code: 'invalid_value', path: ['status'] }]);
  });

  it('accepts a totalMinor above int4 max (bigint SQL sum of 50 x 10000 x int4 max fits a safe integer)', () => {
    const totalMinor = 50 * 10_000 * INT4_MAX;

    expect(parseOk(OrderDto, { ...VALID_ORDER, totalMinor }).totalMinor).toBe(1_073_741_823_500_000);
  });

  it.each([
    ['totalMinor', 1.5, 'invalid_type'],
    ['totalMinor', '259800', 'invalid_type'],
    ['createdAt', new Date('2026-12-09T10:00:00.000Z'), 'invalid_type'],
    ['createdAt', '2026-12-09', 'invalid_format'],
  ])('rejects %s given %j', (field, value, code) => {
    expect(issuesOf(OrderDto, { ...VALID_ORDER, [field]: value })).toEqual([{ code, path: [field] }]);
  });

  it('reports the path of an invalid nested item', () => {
    const input = { ...VALID_ORDER, items: [VALID_ORDER.items[0], { productId: 4, quantity: 1 }] };

    expect(issuesOf(OrderDto, input)).toEqual([{ code: 'invalid_type', path: ['items', 1, 'unitPriceMinor'] }]);
  });
});

describe('OrderStatusHistoryEntryDto', () => {
  it.each([
    ['initial entry with null fromStatus', { fromStatus: null, toStatus: 'CREATED', changedAt: '2026-12-09T10:00:00.000Z' }],
    ['transition entry', { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: '2026-12-09T10:05:00.000Z' }],
  ])('accepts %s unchanged', (_case, entry) => {
    expect(parseOk(OrderStatusHistoryEntryDto, entry)).toEqual(entry);
  });

  it('rejects a missing fromStatus (must be explicit null)', () => {
    expect(issuesOf(OrderStatusHistoryEntryDto, { toStatus: 'CREATED', changedAt: '2026-12-09T10:00:00.000Z' })).toEqual([
      { code: 'invalid_value', path: ['fromStatus'] },
    ]);
  });

  it('rejects a null toStatus', () => {
    expect(
      issuesOf(OrderStatusHistoryEntryDto, { fromStatus: 'CREATED', toStatus: null, changedAt: '2026-12-09T10:00:00.000Z' }),
    ).toEqual([{ code: 'invalid_value', path: ['toStatus'] }]);
  });

  it('rejects an unknown fromStatus', () => {
    expect(
      issuesOf(OrderStatusHistoryEntryDto, { fromStatus: 'PAID', toStatus: 'SHIPPED', changedAt: '2026-12-09T10:00:00.000Z' }),
    ).toEqual([{ code: 'invalid_value', path: ['fromStatus'] }]);
  });
});

describe('ChangeOrderStatusRequest', () => {
  it.each([['CREATED'], ['CONFIRMED'], ['SHIPPED']])('accepts toStatus %s', (toStatus) => {
    expect(parseOk(ChangeOrderStatusRequest, { toStatus })).toEqual({ toStatus });
  });

  it.each([['confirmed'], ['PAID'], [''], [null]])('rejects toStatus %j', (toStatus) => {
    expect(issuesOf(ChangeOrderStatusRequest, { toStatus })).toEqual([{ code: 'invalid_value', path: ['toStatus'] }]);
  });
});
