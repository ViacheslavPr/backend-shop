import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import * as contracts from '../src/index.ts';

const EXPECTED_RUNTIME_EXPORTS = [
  'ChangeOrderStatusRequest',
  'CreateOrderRequest',
  'CreateProductRequest',
  'EVENT_TYPES',
  'Email',
  'EventEnvelope',
  'IdParam',
  'IdempotencyKey',
  'LoginRequest',
  'LogoutRequest',
  'OrderCreatedPayload',
  'OrderDto',
  'OrderItemDto',
  'OrderStatus',
  'OrderStatusChangedPayload',
  'OrderStatusHistoryEntryDto',
  'PageQuery',
  'ProblemDetails',
  'ProductDto',
  'ProductPriceChangedPayload',
  'RefreshRequest',
  'RegisterRequest',
  'TokenResponse',
  'UpdateProductPriceRequest',
  'eventPayloadSchemas',
  'page',
];

describe('@orders/contracts public API', () => {
  it('the entry point exports exactly the schemas, constants and helpers of the plan', () => {
    expect(Object.keys(contracts).sort()).toEqual([...EXPECTED_RUNTIME_EXPORTS].sort());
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
