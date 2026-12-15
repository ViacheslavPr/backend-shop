import { describe, expect, it } from 'vitest';
import {
  ChangeOrderStatusRequest,
  CreateOrderRequest,
  MAX_ORDER_QUANTITY,
  OrderDto,
  OrderItemDto,
  OrderStatusHistoryDto,
  OrderStatusHistoryEntryDto,
} from '../../index.ts';
import { INT4_MAX } from '../../shared/limits/index.ts';
import { issuesOf, parseOk } from '../../testing/issues/index.ts';
import { ISO_TIMESTAMP } from '../../testing/iso-timestamp/index.ts';

function items(count: number, productId = 1, quantity = 1): CreateOrderRequest['items'] {
  return Array.from({ length: count }, (_unused, index) => ({ productId: productId + index, quantity }));
}

const VALID_ORDER = {
  id: 10,
  userId: 3,
  status: 'CREATED',
  createdAt: ISO_TIMESTAMP,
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
    ['10000 (max)', MAX_ORDER_QUANTITY],
  ])('accepts quantity %s', (_case, quantity) => {
    expect(parseOk(CreateOrderRequest, { items: [{ productId: 1, quantity }] }).items).toEqual([
      { productId: 1, quantity },
    ]);
  });

  it.each([
    ['0', 0, 'too_small'],
    ['-1', -1, 'too_small'],
    ['10001', MAX_ORDER_QUANTITY + 1, 'too_big'],
    ['a float', 2.5, 'invalid_type'],
  ])('rejects quantity %s', (_case, quantity, code) => {
    expect(issuesOf(CreateOrderRequest, { items: [{ productId: 1, quantity }] })).toEqual([
      { code, path: ['items', 0, 'quantity'] },
    ]);
  });

  it('reports the index of the invalid item among valid ones', () => {
    const input = {
      items: [
        { productId: 1, quantity: 1 },
        { productId: 2, quantity: 1 },
        { productId: 3, quantity: 0 },
      ],
    };

    expect(issuesOf(CreateOrderRequest, input)).toEqual([{ code: 'too_small', path: ['items', 2, 'quantity'] }]);
  });

  it('accepts duplicate productIds (business-logic merges them)', () => {
    const input = {
      items: [
        { productId: 5, quantity: 2 },
        { productId: 5, quantity: 3 },
      ],
    };

    expect(parseOk(CreateOrderRequest, input)).toEqual(input);
  });

  it('accepts every limit at its maximum at once (50 items x quantity 10000 x int4 max productId)', () => {
    const input = { items: items(50, INT4_MAX - 49, MAX_ORDER_QUANTITY) };

    expect(parseOk(CreateOrderRequest, input)).toEqual(input);
  });
});

describe('CreateOrderRequest: summed quantity per productId', () => {
  // Business logic merges lines of one product into one order_items row, so the per-line bound alone
  // lets 50 x 10000 of one product through as quantity 500000. The bound applies to the merged sum.

  /** `count` lines of the same `productId`, each of `quantity`. */
  function sameProduct(count: number, quantity: number, productId = 1): CreateOrderRequest['items'] {
    return Array.from({ length: count }, () => ({ productId, quantity }));
  }

  it('limits the sum with the exported MAX_ORDER_QUANTITY: MAX accepted, MAX + 1 rejected at ["items"]', () => {
    const atMax = {
      items: [
        { productId: 1, quantity: MAX_ORDER_QUANTITY - 1 },
        { productId: 1, quantity: 1 },
      ],
    };
    const overMax = {
      items: [
        { productId: 1, quantity: MAX_ORDER_QUANTITY },
        { productId: 1, quantity: 1 },
      ],
    };

    expect(parseOk(CreateOrderRequest, atMax)).toEqual(atMax);
    expect(issuesOf(CreateOrderRequest, overMax)).toEqual([{ code: 'custom', path: ['items'] }]);
  });

  it.each([
    [
      '5000 + 5000 of one product (sum 10000, max)',
      [
        { productId: 1, quantity: 5000 },
        { productId: 1, quantity: 5000 },
      ],
    ],
    ['50 lines x 200 of one product (sum 10000, max)', sameProduct(50, 200)],
    [
      '10000 + 10000 of two different products',
      [
        { productId: 1, quantity: MAX_ORDER_QUANTITY },
        { productId: 2, quantity: MAX_ORDER_QUANTITY },
      ],
    ],
    [
      '10000 of product 1 next to 4999 + 5001 of product 2, lines interleaved',
      [
        { productId: 2, quantity: 4999 },
        { productId: 1, quantity: MAX_ORDER_QUANTITY },
        { productId: 2, quantity: 5001 },
      ],
    ],
  ])('accepts %s unchanged (merging is business logic)', (_case, lines) => {
    const input = { items: lines };

    expect(parseOk(CreateOrderRequest, input)).toEqual(input);
  });

  it.each([
    [
      '5000 + 5001 of one product (sum 10001)',
      [
        { productId: 1, quantity: 5000 },
        { productId: 1, quantity: 5001 },
      ],
    ],
    ['50 lines x 201 of one product (sum 10050)', sameProduct(50, 201)],
    ['50 lines x 10000 of one product (sum 500000)', sameProduct(50, MAX_ORDER_QUANTITY)],
    [
      'product 2 at 5000 + 5001 while product 1 at 10000 is fine',
      [
        { productId: 1, quantity: MAX_ORDER_QUANTITY },
        { productId: 2, quantity: 5000 },
        { productId: 2, quantity: 5001 },
      ],
    ],
    [
      'product int4 max at 1 + 10000',
      [
        { productId: INT4_MAX, quantity: 1 },
        { productId: INT4_MAX, quantity: MAX_ORDER_QUANTITY },
      ],
    ],
  ])('rejects %s with one custom issue at ["items"]', (_case, lines) => {
    expect(issuesOf(CreateOrderRequest, { items: lines })).toEqual([{ code: 'custom', path: ['items'] }]);
  });

  it.each([
    [
      'a line of 10001 next to 5000 of the same product',
      [
        { productId: 1, quantity: MAX_ORDER_QUANTITY + 1 },
        { productId: 1, quantity: 5000 },
      ],
      [{ code: 'too_big', path: ['items', 0, 'quantity'] }],
    ],
    [
      'a single line of 10001',
      [{ productId: 1, quantity: MAX_ORDER_QUANTITY + 1 }],
      [{ code: 'too_big', path: ['items', 0, 'quantity'] }],
    ],
    [
      'an invalid productId 0 next to 6000 + 6000 of product 1',
      [
        { productId: 1, quantity: 6000 },
        { productId: 1, quantity: 6000 },
        { productId: 0, quantity: 1 },
      ],
      [{ code: 'too_small', path: ['items', 2, 'productId'] }],
    ],
    [
      'a float quantity next to 6000 + 6000 of product 1',
      [
        { productId: 1, quantity: 6000 },
        { productId: 1, quantity: 6000 },
        { productId: 1, quantity: 1.5 },
      ],
      [{ code: 'invalid_type', path: ['items', 2, 'quantity'] }],
    ],
    ['51 lines x 200 of one product (sum 10200)', sameProduct(51, 200), [{ code: 'too_big', path: ['items'] }]],
  ])('reports only the per-line/per-array issue for %s, no summed-quantity issue on top', (_case, lines, expected) => {
    expect(issuesOf(CreateOrderRequest, { items: lines })).toEqual(expected);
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
    const totalMinor = 50 * MAX_ORDER_QUANTITY * INT4_MAX;

    expect(parseOk(OrderDto, { ...VALID_ORDER, totalMinor }).totalMinor).toBe(1_073_741_823_500_000);
  });

  it.each([
    ['totalMinor', 1.5, 'invalid_type'],
    ['totalMinor', '259800', 'invalid_type'],
    ['createdAt', new Date(ISO_TIMESTAMP), 'invalid_type'],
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
    ['initial entry with null fromStatus', { fromStatus: null, toStatus: 'CREATED', changedAt: ISO_TIMESTAMP }],
    ['transition entry', { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: '2026-12-09T10:05:00.000Z' }],
  ])('accepts %s unchanged', (_case, entry) => {
    expect(parseOk(OrderStatusHistoryEntryDto, entry)).toEqual(entry);
  });

  it('rejects a missing fromStatus (must be explicit null)', () => {
    expect(issuesOf(OrderStatusHistoryEntryDto, { toStatus: 'CREATED', changedAt: ISO_TIMESTAMP })).toEqual([
      { code: 'invalid_value', path: ['fromStatus'] },
    ]);
  });

  it('rejects a null toStatus', () => {
    expect(
      issuesOf(OrderStatusHistoryEntryDto, { fromStatus: 'CREATED', toStatus: null, changedAt: ISO_TIMESTAMP }),
    ).toEqual([{ code: 'invalid_value', path: ['toStatus'] }]);
  });

  it('rejects an unknown fromStatus', () => {
    expect(
      issuesOf(OrderStatusHistoryEntryDto, { fromStatus: 'PAID', toStatus: 'SHIPPED', changedAt: ISO_TIMESTAMP }),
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

describe('OrderStatusHistoryDto', () => {
  it.each([
    ['an empty history', []],
    [
      'two entries, oldest first',
      [
        { fromStatus: null, toStatus: 'CREATED', changedAt: ISO_TIMESTAMP },
        { fromStatus: 'CREATED', toStatus: 'CONFIRMED', changedAt: '2026-12-09T10:05:00.000Z' },
      ],
    ],
  ])('accepts %s unchanged', (_case, history) => {
    expect(parseOk(OrderStatusHistoryDto, history)).toEqual(history);
  });

  it('drops a field the contract does not have, like OrderStatusHistoryEntryDto', () => {
    const entry = { fromStatus: null, toStatus: 'CREATED', changedAt: ISO_TIMESTAMP };

    expect(parseOk(OrderStatusHistoryDto, [{ ...entry, actor: 'admin' }])).toEqual([entry]);
  });

  it('rejects an invalid entry, naming its index', () => {
    expect(
      issuesOf(OrderStatusHistoryDto, [
        { fromStatus: null, toStatus: 'CREATED', changedAt: ISO_TIMESTAMP },
        { fromStatus: 'CREATED', toStatus: null, changedAt: ISO_TIMESTAMP },
      ]),
    ).toEqual([{ code: 'invalid_value', path: [1, 'toStatus'] }]);
  });

  it('rejects a single entry that is not in an array', () => {
    expect(
      issuesOf(OrderStatusHistoryDto, { fromStatus: null, toStatus: 'CREATED', changedAt: ISO_TIMESTAMP }),
    ).toEqual([{ code: 'invalid_type', path: [] }]);
  });
});
