import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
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
  'IDEMPOTENCY_KEY_PATTERN',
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
  'MAX_EMAIL_LENGTH',
  'MAX_USER_NAME_LENGTH',
  'MIN_ERROR_STATUS',
  'NewEmail',
  'OrderCreatedPayload',
  'OrderDto',
  'OrderItemDto',
  'OrderPageDto',
  'OrderStatus',
  'OrderStatusChangedPayload',
  'OrderStatusHistoryDto',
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
    expect(Object.keys(contracts).toSorted()).toEqual([...EXPECTED_RUNTIME_EXPORTS].toSorted());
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
    expect([contracts.TOKEN_TYPE_BEARER, contracts.PASSWORD_NORMAL_FORM, contracts.API_KEY_HEADER]).toEqual([
      'Bearer',
      'NFC',
      'x-api-key',
    ]);
  });

  it('package.json exposes only ./src/index.ts and depends at runtime on zod alone, at the exact catalog version', async () => {
    // Arrange
    const manifest: unknown = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    const workspace = await readFile(new URL('../../../pnpm-workspace.yaml', import.meta.url), 'utf8');

    // Assert
    expect(manifest).toMatchObject({
      name: '@orders/contracts',
      type: 'module',
      exports: { '.': './src/index.ts' },
      dependencies: { zod: 'catalog:' },
    });
    expect(Reflect.get(Object(manifest), 'dependencies')).toEqual({ zod: 'catalog:' });
    expect(workspace).toMatch(/^catalog:\n(?: {2}.+\n)*? {2}zod: \d+\.\d+\.\d+\n/m);
  });
});

/** Exported schemas that are no OpenAPI component of their own, each with the reason. */
const NOT_COMPONENTS: Readonly<Record<string, string>> = {
  Email: 'a field of LoginRequest, described inline',
  NewEmail: 'a field of RegisterRequest, described inline',
  IdempotencyKey: 'the value of the Idempotency-Key header, described as a header parameter by the app',
  IdempotencyKeyHeader: 'request headers: OpenAPI describes them as parameters, never as a schema component',
  IdParam: 'z.coerce variant no route parses with; routes use StrictIdParam from core',
  PageQuery: 'z.coerce variant no route parses with; routes use StrictPageQuery from core',
  EventEnvelope: 'an outbox event, not an HTTP shape',
  OrderCreatedPayload: 'an outbox event payload, not an HTTP shape',
  OrderStatusChangedPayload: 'an outbox event payload, not an HTTP shape',
  ProductPriceChangedPayload: 'an outbox event payload, not an HTTP shape',
  ProductCreatedPayload: 'an outbox event payload, not an HTTP shape',
};

function exportedSchemas(): readonly (readonly [string, z.ZodType])[] {
  return Object.entries(contracts).flatMap(([name, value]) =>
    value instanceof z.ZodType ? [[name, value] as const] : [],
  );
}

function componentSchemas(): readonly (readonly [string, z.ZodType])[] {
  return exportedSchemas().filter(([name]) => !(name in NOT_COMPONENTS));
}

function examplesOf(schema: z.ZodType): readonly unknown[] {
  const examples = schema.meta()?.examples;
  return Array.isArray(examples) ? examples : [];
}

describe('OpenAPI metadata of the HTTP schemas', () => {
  it('names exactly these schemas as components', () => {
    expect(
      componentSchemas()
        .map(([name]) => name)
        .toSorted(),
    ).toEqual([
      'ChangeOrderStatusRequest',
      'CreateOrderRequest',
      'CreateProductRequest',
      'LoginRequest',
      'LogoutRequest',
      'OrderDto',
      'OrderItemDto',
      'OrderPageDto',
      'OrderStatus',
      'OrderStatusHistoryDto',
      'OrderStatusHistoryEntryDto',
      'ProblemDetails',
      'ProductDto',
      'ReadinessResponse',
      'RefreshRequest',
      'RegisterRequest',
      'TokenResponse',
      'UpdateProductPriceRequest',
    ]);
  });

  it('lists only real exported schemas as exceptions', () => {
    expect(
      Object.keys(NOT_COMPONENTS).filter((name) => !exportedSchemas().some(([exported]) => exported === name)),
    ).toEqual([]);
  });

  it.each(componentSchemas())(
    '%s has its export name as meta id, a description and at least one example',
    (name, schema) => {
      const meta = schema.meta();

      expect(meta?.id).toBe(name);
      expect(meta?.description).toMatch(/\S/);
      expect(examplesOf(schema).length).toBeGreaterThan(0);
    },
  );

  it.each(Object.keys(NOT_COMPONENTS))('%s carries no meta id, so it never becomes a component by accident', (name) => {
    const schema = exportedSchemas().find(([exported]) => exported === name)?.[1];

    expect(schema?.meta()?.id).toBeUndefined();
  });

  it.each([...componentSchemas(), ['Email', contracts.Email] as const, ['NewEmail', contracts.NewEmail] as const])(
    'every example of %s parses to itself',
    (_name, schema) => {
      const examples = examplesOf(schema);

      expect(examples.map((example) => schema.safeParse(example).data)).toEqual(examples);
    },
  );

  it('Email is described as an e-mail on the wire, where its pipe hides the format from the input JSON schema', () => {
    expect(z.toJSONSchema(contracts.Email, { io: 'input' })).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'string',
      format: 'email',
      description: contracts.Email.meta()?.description,
      examples: contracts.Email.meta()?.examples,
    });
  });

  it('NewEmail is described as an e-mail whose bound after trimming is an x- field, never a maxLength', () => {
    expect(z.toJSONSchema(contracts.NewEmail, { io: 'input' })).toEqual({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'string',
      format: 'email',
      'x-maxLength': contracts.MAX_EMAIL_LENGTH,
      description: contracts.NewEmail.meta()?.description,
      examples: contracts.NewEmail.meta()?.examples,
    });
  });
});
