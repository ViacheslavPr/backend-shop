import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import * as contracts from './index.ts';

const EXPECTED_RUNTIME_EXPORTS = [
  'API_KEY_HEADER',
  'ChangeOrderStatusRequest',
  'CreateOrderRequest',
  'CreateProductRequest',
  'DEFAULT_PAGE_LIMIT',
  'EVENT_TYPE',
  'EVENT_TYPES',
  'EVENT_VERSION',
  'Email',
  'EventEnvelope',
  'INT4_MAX',
  'INT4_MIN',
  'IdParam',
  'IdempotencyKey',
  'IdempotencyKeyHeader',
  'LoginRequest',
  'LogoutRequest',
  'MAX_CURSOR_LENGTH',
  'MAX_ERROR_STATUS',
  'MAX_IDEMPOTENCY_KEY_LENGTH',
  'MAX_ORDER_ITEMS',
  'MAX_ORDER_QUANTITY',
  'MAX_PAGE_LIMIT',
  'MAX_PRODUCT_NAME_LENGTH',
  'MAX_USER_NAME_LENGTH',
  'MIN_ERROR_STATUS',
  'OrderCreatedPayload',
  'OrderDto',
  'OrderItemDto',
  'OrderStatus',
  'OrderStatusChangedPayload',
  'OrderStatusHistoryEntryDto',
  'PASSWORD_NORMAL_FORM',
  'PageQuery',
  'ProblemDetails',
  'ProductCreatedPayload',
  'ProductDto',
  'ProductPriceChangedPayload',
  'ReadinessResponse',
  'RefreshRequest',
  'RegisterRequest',
  'TOKEN_TYPE_BEARER',
  'TokenResponse',
  'UpdateProductPriceRequest',
  'eventPayloadSchemas',
  'page',
];

describe('@orders/contracts public API', () => {
  it('the entry point exports exactly the schemas, constants and helpers of the plan', () => {
    expect(Object.keys(contracts).sort()).toEqual([...EXPECTED_RUNTIME_EXPORTS].sort());
  });

  it('INT4_MAX is the PostgreSQL int4 maximum, the one bound every app and core share', () => {
    expect(contracts.INT4_MAX).toBe(2147483647);
    expect(contracts.INT4_MIN).toBe(-2147483648);
  });

  it('MAX_ORDER_QUANTITY is 10000, the most of one product an order may hold (per line and summed per productId)', () => {
    expect(contracts.MAX_ORDER_QUANTITY).toBe(10000);
  });

  // The wire strings below are pinned here once, as literals from the specs; every other file imports them.
  it('the wire strings: Bearer token type (RFC 6750), NFC password form, x-api-key header', () => {
    expect([contracts.TOKEN_TYPE_BEARER, contracts.PASSWORD_NORMAL_FORM, contracts.API_KEY_HEADER]).toEqual(['Bearer', 'NFC', 'x-api-key']);
  });

  it('package.json exposes only ./src/index.ts and depends at runtime on zod alone', async () => {
    // Arrange
    const manifest: unknown = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

    // Assert
    expect(manifest).toMatchObject({
      name: '@orders/contracts',
      type: 'module',
      exports: { '.': './src/index.ts' },
      dependencies: { zod: expect.stringMatching(/^\d+\.\d+\.\d+$/) },
    });
    expect(Object.keys(Reflect.get(Object(manifest), 'dependencies'))).toEqual(['zod']);
  });
});
