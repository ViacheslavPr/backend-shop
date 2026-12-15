import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TokenResponse } from '@orders/contracts';
import { buildOpenApiDocument } from '../../../../../http.ts';
import type { ApiDocumentInfo, OperationSpec } from '../../../../../http.ts';
import { jsonKeyPaths, openApiProblems } from '../../../../../testing/openapi/index.ts';
import { JSON_CONTENT_TYPE } from '../index.ts';

const INFO: ApiDocumentInfo = { title: 'Components', version: '0.0.1' };
const INT_MAX = Number.MAX_SAFE_INTEGER;

interface CategoryNode {
  readonly name: string;
  readonly children: readonly CategoryNode[];
}

// Small schemas built for these tests only; contracts get their ids in phase O2.
const Money = z.object({ amountMinor: z.int().min(0) }).meta({ id: 'Money' });
const Line = z.object({ price: Money, quantity: z.int().min(1).max(10) }).meta({ id: 'Line' });
const SortOrder = z.enum(['asc', 'desc']).meta({ id: 'SortOrder' });
const Category: z.ZodType<CategoryNode> = z
  .object({
    name: z.string(),
    get children() {
      return z.array(Category);
    },
  })
  .meta({ id: 'Category' });
// Strict on input and output alike, so its input and output JSON are the same.
const Address = z.strictObject({ city: z.string().min(1) }).meta({ id: 'Address' });

const MONEY_OUTPUT_JSON = {
  type: 'object',
  properties: { amountMinor: { type: 'integer', minimum: 0, maximum: INT_MAX } },
  required: ['amountMinor'],
  additionalProperties: false,
};

function operation(operationId: string, overrides: Partial<OperationSpec>): OperationSpec {
  return {
    method: 'GET',
    path: `/${operationId}`,
    operationId,
    tags: ['things'],
    summary: operationId,
    responses: { 200: { description: 'OK' } },
    ...overrides,
  };
}

function okWith(schema: z.ZodType): OperationSpec['responses'] {
  return { 200: { description: 'OK', schema } };
}

describe('buildOpenApiDocument: schemas with meta id become components', () => {
  it('references a response schema with an id through #/components/schemas and stores it once', () => {
    const operations = [
      operation('getPrice', { responses: okWith(Money) }),
      operation('getOtherPrice', { responses: okWith(Money) }),
    ];

    const document = buildOpenApiDocument(INFO, operations);

    expect(document.components).toStrictEqual({ schemas: { Money: MONEY_OUTPUT_JSON } });
    expect(document.paths).toStrictEqual({
      '/getPrice': {
        get: {
          operationId: 'getPrice',
          tags: ['things'],
          summary: 'getPrice',
          responses: {
            '200': {
              description: 'OK',
              content: { [JSON_CONTENT_TYPE]: { schema: { $ref: '#/components/schemas/Money' } } },
            },
          },
        },
      },
      '/getOtherPrice': {
        get: {
          operationId: 'getOtherPrice',
          tags: ['things'],
          summary: 'getOtherPrice',
          responses: {
            '200': {
              description: 'OK',
              content: { [JSON_CONTENT_TYPE]: { schema: { $ref: '#/components/schemas/Money' } } },
            },
          },
        },
      },
    });
  });

  it('hoists a nested id into its own component and points the parent at it', () => {
    const document = buildOpenApiDocument(INFO, [
      operation('getLine', { responses: okWith(z.object({ line: Line, total: Money })) }),
    ]);

    expect(document.components).toStrictEqual({
      schemas: {
        Line: {
          type: 'object',
          properties: {
            price: { $ref: '#/components/schemas/Money' },
            quantity: { type: 'integer', minimum: 1, maximum: 10 },
          },
          required: ['price', 'quantity'],
          additionalProperties: false,
        },
        Money: MONEY_OUTPUT_JSON,
      },
    });
    expect(document.paths['/getLine']).toStrictEqual({
      get: {
        operationId: 'getLine',
        tags: ['things'],
        summary: 'getLine',
        responses: {
          '200': {
            description: 'OK',
            content: {
              [JSON_CONTENT_TYPE]: {
                schema: {
                  type: 'object',
                  properties: {
                    line: { $ref: '#/components/schemas/Line' },
                    total: { $ref: '#/components/schemas/Money' },
                  },
                  required: ['line', 'total'],
                  additionalProperties: false,
                },
              },
            },
          },
        },
      },
    });
  });

  it('turns a recursive schema into a component that references itself', () => {
    const document = buildOpenApiDocument(INFO, [operation('getCategory', { responses: okWith(Category) })]);

    expect(document.components).toStrictEqual({
      schemas: {
        Category: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            children: { type: 'array', items: { $ref: '#/components/schemas/Category' } },
          },
          required: ['name', 'children'],
          additionalProperties: false,
        },
      },
    });
  });

  it('references an id carried by a parameter field', () => {
    const document = buildOpenApiDocument(INFO, [
      operation('listSorted', { query: z.object({ sort: SortOrder.optional() }) }),
    ]);

    expect(document.components).toStrictEqual({ schemas: { SortOrder: { type: 'string', enum: ['asc', 'desc'] } } });
    expect(document.paths['/listSorted']).toStrictEqual({
      get: {
        operationId: 'listSorted',
        tags: ['things'],
        summary: 'listSorted',
        parameters: [
          { name: 'sort', in: 'query', required: false, schema: { $ref: '#/components/schemas/SortOrder' } },
        ],
        responses: { '200': { description: 'OK' } },
      },
    });
  });

  it('shares one component between a request body and a response when input and output JSON agree', () => {
    const document = buildOpenApiDocument(INFO, [
      operation('putAddress', { method: 'PUT', body: Address, responses: okWith(Address) }),
    ]);

    expect(document.components).toStrictEqual({
      schemas: {
        Address: {
          type: 'object',
          properties: { city: { type: 'string', minLength: 1 } },
          required: ['city'],
          additionalProperties: false,
        },
      },
    });
    expect(document.paths['/putAddress']).toStrictEqual({
      put: {
        operationId: 'putAddress',
        tags: ['things'],
        summary: 'putAddress',
        requestBody: {
          required: true,
          content: { [JSON_CONTENT_TYPE]: { schema: { $ref: '#/components/schemas/Address' } } },
        },
        responses: {
          '200': {
            description: 'OK',
            content: { [JSON_CONTENT_TYPE]: { schema: { $ref: '#/components/schemas/Address' } } },
          },
        },
      },
    });
  });

  it('accepts two schema instances under one id when their JSON is identical', () => {
    const MoneyCopy = z.object({ amountMinor: z.int().min(0) }).meta({ id: 'Money' });

    const document = buildOpenApiDocument(INFO, [
      operation('getPrice', { responses: okWith(Money) }),
      operation('getCopy', { responses: okWith(MoneyCopy) }),
    ]);

    expect(document.components).toStrictEqual({ schemas: { Money: MONEY_OUTPUT_JSON } });
  });

  it('leaves no $schema, $id or $defs and stays valid with nested, recursive and parameter ids together', async () => {
    const operations = [
      operation('getLine', { responses: okWith(z.object({ line: Line, total: Money })) }),
      operation('getCategory', { responses: okWith(Category) }),
      operation('listSorted', { query: z.object({ sort: SortOrder.optional() }) }),
      operation('putAddress', { method: 'PUT', body: Address, responses: okWith(Address) }),
    ];

    const document = buildOpenApiDocument(INFO, operations);

    expect({
      $schema: jsonKeyPaths(document, '$schema'),
      $id: jsonKeyPaths(document, '$id'),
      $defs: jsonKeyPaths(document, '$defs'),
    }).toEqual({ $schema: [], $id: [], $defs: [] });
    expect(Object.keys(document.components.schemas).toSorted()).toEqual([
      'Address',
      'Category',
      'Line',
      'Money',
      'SortOrder',
    ]);
    expect(await openApiProblems(document)).toEqual([]);
  });
});

describe('buildOpenApiDocument: one id, two JSON shapes', () => {
  const MONEY_CONFLICT = /^OpenAPI schema id "Money" maps to two different JSON schemas$/;

  it('throws when two different schemas share an id', () => {
    const OtherMoney = z.object({ amount: z.string() }).meta({ id: 'Money' });

    expect(() =>
      buildOpenApiDocument(INFO, [
        operation('getPrice', { responses: okWith(Money) }),
        operation('getOther', { responses: okWith(OtherMoney) }),
      ]),
    ).toThrow(MONEY_CONFLICT);
  });

  it('throws when the clashing id is nested inside another component', () => {
    const OtherMoney = z.object({ amountMinor: z.int().min(1) }).meta({ id: 'Money' });

    expect(() =>
      buildOpenApiDocument(INFO, [
        operation('getLine', { responses: okWith(Line) }),
        operation('getOther', { responses: okWith(OtherMoney) }),
      ]),
    ).toThrow(MONEY_CONFLICT);
  });

  it('throws when one schema has different input and output JSON and is used both ways', () => {
    // z.object adds `additionalProperties: false` only on output.
    expect(() =>
      buildOpenApiDocument(INFO, [operation('putPrice', { method: 'PUT', body: Money, responses: okWith(Money) })]),
    ).toThrow(MONEY_CONFLICT);
  });

  it('throws for the input/output clash across two operations too', () => {
    expect(() =>
      buildOpenApiDocument(INFO, [
        operation('postPrice', { method: 'POST', body: Money }),
        operation('getPrice', { responses: okWith(Money) }),
      ]),
    ).toThrow(MONEY_CONFLICT);
  });

  it('accepts the same schema used only as input in several places', () => {
    const document = buildOpenApiDocument(INFO, [
      operation('postPrice', { method: 'POST', body: Money }),
      operation('putPrice', { method: 'PUT', body: Money }),
    ]);

    expect(document.components).toStrictEqual({
      schemas: {
        Money: {
          type: 'object',
          properties: { amountMinor: { type: 'integer', minimum: 0, maximum: INT_MAX } },
          required: ['amountMinor'],
        },
      },
    });
  });
});

describe('buildOpenApiDocument: a recursive schema needs an id', () => {
  // The same shape as Category, without `.meta({ id })`: Zod has no name to reference it by.
  const Anonymous: z.ZodType<CategoryNode> = z.object({
    name: z.string(),
    get children() {
      return z.array(Anonymous);
    },
  });

  it('throws for a recursive response schema without an id at the root, where Zod would emit $ref "#"', () => {
    expect(() => buildOpenApiDocument(INFO, [operation('getAnonymous', { responses: okWith(Anonymous) })])).toThrow(
      new Error('Recursive schema needs .meta({ id })'),
    );
  });

  it('throws for a recursive schema without an id nested in a field, where Zod would invent __schema0', () => {
    expect(() =>
      buildOpenApiDocument(INFO, [operation('getWrapped', { responses: okWith(z.object({ tree: Anonymous })) })]),
    ).toThrow(new Error('Recursive schema needs .meta({ id })'));
  });

  it('throws for a recursive request body without an id too', () => {
    expect(() => buildOpenApiDocument(INFO, [operation('putAnonymous', { method: 'PUT', body: Anonymous })])).toThrow(
      new Error('Recursive schema needs .meta({ id })'),
    );
  });
});

describe('buildOpenApiDocument: property names that look like JSON Schema keywords', () => {
  // Only the keys Zod adds at the root of a conversion and at the root of each $defs entry are removed;
  // a field that happens to be named $id, $defs or $schema is data and stays at any depth.
  const Dollar = z.object({ $schema: z.string(), $id: z.int().min(0).max(5) }).meta({ id: 'Dollar' });
  const DollarFields = z.object({
    $id: z.string(),
    $defs: z.string(),
    $schema: z.string(),
    nested: z.object({ $id: z.string() }),
    dollar: Dollar,
  });

  it('keeps $id, $defs and $schema fields in properties and in required, nested and inside components, and stays valid', async () => {
    const document = buildOpenApiDocument(INFO, [operation('getDollar', { responses: okWith(DollarFields) })]);

    expect(document.paths['/getDollar']?.get?.responses).toStrictEqual({
      '200': {
        description: 'OK',
        content: {
          [JSON_CONTENT_TYPE]: {
            schema: {
              type: 'object',
              properties: {
                $id: { type: 'string' },
                $defs: { type: 'string' },
                $schema: { type: 'string' },
                nested: {
                  type: 'object',
                  properties: { $id: { type: 'string' } },
                  required: ['$id'],
                  additionalProperties: false,
                },
                dollar: { $ref: '#/components/schemas/Dollar' },
              },
              required: ['$id', '$defs', '$schema', 'nested', 'dollar'],
              additionalProperties: false,
            },
          },
        },
      },
    });
    expect(document.components).toStrictEqual({
      schemas: {
        Dollar: {
          type: 'object',
          properties: { $schema: { type: 'string' }, $id: { type: 'integer', minimum: 0, maximum: 5 } },
          required: ['$schema', '$id'],
          additionalProperties: false,
        },
      },
    });
    expect(await openApiProblems(document)).toEqual([]);
  });
});

describe('buildOpenApiDocument: a date-time string carries its format, not the regex', () => {
  // The real IsoDateTime of @orders/contracts, reached through a public schema (the package exports no IsoDateTime).
  const IsoDateTime = TokenResponse.shape.refreshExpiresAt;
  // Its description and example come from its meta; the point here is that `pattern` is gone.
  const DATE_TIME_JSON = { ...IsoDateTime.meta(), type: 'string', format: 'date-time' };

  it('describes an IsoDateTime response field as { type, format } with no pattern', () => {
    const document = buildOpenApiDocument(INFO, [
      operation('getStamp', { responses: okWith(z.object({ at: IsoDateTime })) }),
    ]);

    expect(document.paths['/getStamp']?.get?.responses).toStrictEqual({
      '200': {
        description: 'OK',
        content: {
          [JSON_CONTENT_TYPE]: {
            schema: {
              type: 'object',
              properties: { at: DATE_TIME_JSON },
              required: ['at'],
              additionalProperties: false,
            },
          },
        },
      },
    });
  });

  it('drops the pattern from an IsoDateTime query parameter (io input) as well', () => {
    const document = buildOpenApiDocument(INFO, [operation('listSince', { query: z.object({ since: IsoDateTime }) })]);

    expect(document.paths['/listSince']?.get?.parameters).toStrictEqual([
      { name: 'since', in: 'query', required: true, schema: DATE_TIME_JSON },
    ]);
  });

  it('drops the pattern inside a component', () => {
    const Stamped = z.object({ at: IsoDateTime }).meta({ id: 'Stamped' });

    const document = buildOpenApiDocument(INFO, [operation('getStamped', { responses: okWith(Stamped) })]);

    expect(document.components).toStrictEqual({
      schemas: {
        Stamped: { type: 'object', properties: { at: DATE_TIME_JSON }, required: ['at'], additionalProperties: false },
      },
    });
  });

  it('keeps the pattern of a string that has no format', () => {
    const document = buildOpenApiDocument(INFO, [
      operation('getCode', { responses: okWith(z.object({ code: z.string().regex(/^[A-Z]{3}$/) })) }),
    ]);

    expect(document.paths['/getCode']?.get?.responses).toStrictEqual({
      '200': {
        description: 'OK',
        content: {
          [JSON_CONTENT_TYPE]: {
            schema: {
              type: 'object',
              properties: { code: { type: 'string', pattern: '^[A-Z]{3}$' } },
              required: ['code'],
              additionalProperties: false,
            },
          },
        },
      },
    });
  });

  it('keeps the pattern of a string whose format is not date-time', () => {
    const document = buildOpenApiDocument(INFO, [
      operation('getMail', { responses: okWith(z.object({ mail: z.email({ pattern: /^[a-z]+@shop\.test$/ }) })) }),
    ]);

    expect(document.paths['/getMail']?.get?.responses).toStrictEqual({
      '200': {
        description: 'OK',
        content: {
          [JSON_CONTENT_TYPE]: {
            schema: {
              type: 'object',
              properties: { mail: { type: 'string', format: 'email', pattern: '^[a-z]+@shop\\.test$' } },
              required: ['mail'],
              additionalProperties: false,
            },
          },
        },
      },
    });
  });
});
