import { API_KEY_HEADER, TOKEN_TYPE_BEARER, ProblemDetails } from '@orders/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { StrictIdParam, StrictPageQuery, buildOpenApiDocument } from '../../../../http.ts';
import type { ApiDocumentInfo, OperationSpec } from '../../../../http.ts';
import {
  PAGE_CURSOR_JSON,
  PAGE_LIMIT_JSON,
  PROBLEM_DETAILS_JSON,
  PROBLEM_DETAILS_REF,
  STRICT_ID_JSON,
  jsonKeyPaths,
  openApiProblems,
} from '../../../../testing/openapi/index.ts';
import { JSON_CONTENT_TYPE } from './index.ts';
import { PROBLEM_CONTENT_TYPE } from '../../errors/problem/index.ts';

const MINIMAL_INFO: ApiDocumentInfo = { title: 'Shop API', version: '1.2.3' };

function thingOperation(overrides: Partial<OperationSpec>): OperationSpec {
  return {
    method: 'GET',
    path: '/things',
    operationId: 'listThings',
    tags: ['things'],
    summary: 'List things',
    responses: { 200: { description: 'The things' } },
    ...overrides,
  };
}

describe('buildOpenApiDocument: document level', () => {
  it('emits an OpenAPI 3.1 document carrying info, servers, tags, security schemes and global security', () => {
    const info: ApiDocumentInfo = {
      title: 'Shop API',
      version: '1.2.3',
      description: 'Orders and catalog',
      servers: [{ url: '/' }],
      tags: [{ name: 'orders', description: 'Order lifecycle' }],
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      security: [{ bearerAuth: [] }],
    };

    const document = buildOpenApiDocument(info, []);

    expect(document).toStrictEqual({
      openapi: '3.1.1',
      info: { title: 'Shop API', version: '1.2.3', description: 'Orders and catalog' },
      servers: [{ url: '/' }],
      tags: [{ name: 'orders', description: 'Order lifecycle' }],
      paths: {},
      components: {
        schemas: {},
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      },
      security: [{ bearerAuth: [] }],
    });
  });

  it('omits every optional document field that was not given', () => {
    const document = buildOpenApiDocument(MINIMAL_INFO, []);

    expect(document).toStrictEqual({
      openapi: '3.1.1',
      info: { title: 'Shop API', version: '1.2.3' },
      paths: {},
      components: { schemas: {} },
    });
  });

  it('describes an api-key scheme in a header', () => {
    const info: ApiDocumentInfo = {
      ...MINIMAL_INFO,
      securitySchemes: {
        apiKeyAuth: { type: 'apiKey', in: 'header', name: API_KEY_HEADER, description: 'Service key' },
      },
      security: [{ apiKeyAuth: [] }],
    };

    const document = buildOpenApiDocument(info, []);

    expect(document).toStrictEqual({
      openapi: '3.1.1',
      info: { title: 'Shop API', version: '1.2.3' },
      paths: {},
      components: {
        schemas: {},
        securitySchemes: {
          apiKeyAuth: { type: 'apiKey', in: 'header', name: API_KEY_HEADER, description: 'Service key' },
        },
      },
      security: [{ apiKeyAuth: [] }],
    });
  });
});

describe('buildOpenApiDocument: operations and paths', () => {
  it('puts each operation under its path and lower-case method with id, tags, summary and description', () => {
    const operations: readonly OperationSpec[] = [
      thingOperation({ description: 'Newest first' }),
      thingOperation({
        method: 'POST',
        operationId: 'createThing',
        summary: 'Create a thing',
        responses: { 201: { description: 'Created' } },
      }),
      thingOperation({
        method: 'DELETE',
        path: '/things/{id}',
        operationId: 'deleteThing',
        summary: 'Delete a thing',
        params: StrictIdParam,
        responses: { 204: { description: 'Deleted' } },
      }),
    ];

    const document = buildOpenApiDocument(MINIMAL_INFO, operations);

    expect(document.paths).toStrictEqual({
      '/things': {
        get: {
          operationId: 'listThings',
          tags: ['things'],
          summary: 'List things',
          description: 'Newest first',
          responses: { '200': { description: 'The things' } },
        },
        post: {
          operationId: 'createThing',
          tags: ['things'],
          summary: 'Create a thing',
          responses: { '201': { description: 'Created' } },
        },
      },
      '/things/{id}': {
        delete: {
          operationId: 'deleteThing',
          tags: ['things'],
          summary: 'Delete a thing',
          parameters: [{ name: 'id', in: 'path', required: true, schema: STRICT_ID_JSON }],
          responses: { '204': { description: 'Deleted' } },
        },
      },
    });
  });

  it.each([
    ['PUT', 'put'],
    ['PATCH', 'patch'],
  ] as const)('maps method %s to the %s key', (method, key) => {
    const document = buildOpenApiDocument(MINIMAL_INFO, [thingOperation({ method })]);

    expect(Object.keys(document.paths['/things'] ?? {})).toEqual([key]);
  });

  it('keeps per-operation security: [] marks a public operation, a list names schemes, absence inherits', () => {
    const operations: readonly OperationSpec[] = [
      thingOperation({ operationId: 'publicThing', path: '/public', security: [] }),
      thingOperation({ operationId: 'keyedThing', path: '/keyed', security: [{ apiKeyAuth: [] }] }),
      thingOperation({ operationId: 'inheritedThing', path: '/inherited' }),
    ];

    const document = buildOpenApiDocument(MINIMAL_INFO, operations);

    expect(document.paths).toStrictEqual({
      '/public': {
        get: {
          operationId: 'publicThing',
          tags: ['things'],
          summary: 'List things',
          security: [],
          responses: { '200': { description: 'The things' } },
        },
      },
      '/keyed': {
        get: {
          operationId: 'keyedThing',
          tags: ['things'],
          summary: 'List things',
          security: [{ apiKeyAuth: [] }],
          responses: { '200': { description: 'The things' } },
        },
      },
      '/inherited': {
        get: {
          operationId: 'inheritedThing',
          tags: ['things'],
          summary: 'List things',
          responses: { '200': { description: 'The things' } },
        },
      },
    });
  });
});

describe('buildOpenApiDocument: parameters (io input)', () => {
  it('turns StrictIdParam into one required path parameter holding the wire string schema with its int4 bounds', () => {
    const operation = thingOperation({ path: '/orders/{id}', operationId: 'getOrder', params: StrictIdParam });

    const document = buildOpenApiDocument(MINIMAL_INFO, [operation]);

    expect(document.paths['/orders/{id}']).toStrictEqual({
      get: {
        operationId: 'getOrder',
        tags: ['things'],
        summary: 'List things',
        parameters: [{ name: 'id', in: 'path', required: true, schema: STRICT_ID_JSON }],
        responses: { '200': { description: 'The things' } },
      },
    });
  });

  it('turns StrictPageQuery into two optional query parameters: limit states its default and bounds, cursor its length', () => {
    const operation = thingOperation({ query: StrictPageQuery });

    const document = buildOpenApiDocument(MINIMAL_INFO, [operation]);

    expect(document.paths['/things']).toStrictEqual({
      get: {
        operationId: 'listThings',
        tags: ['things'],
        summary: 'List things',
        parameters: [
          { name: 'limit', in: 'query', required: false, schema: PAGE_LIMIT_JSON },
          { name: 'cursor', in: 'query', required: false, schema: PAGE_CURSOR_JSON },
        ],
        responses: { '200': { description: 'The things' } },
      },
    });
  });

  it('orders parameters path, query, header, each in object key order, with required taken from optionality', () => {
    const operation = thingOperation({
      path: '/shops/{shopId}/things/{id}',
      params: z.object({ shopId: z.string().min(1), id: z.string().min(1) }),
      query: z.object({ q: z.string().min(1), page: z.string().optional() }),
      headers: z.object({ 'idempotency-key': z.string().min(1).max(200), 'x-trace': z.string().optional() }),
    });

    const document = buildOpenApiDocument(MINIMAL_INFO, [operation]);

    expect(document.paths['/shops/{shopId}/things/{id}']).toStrictEqual({
      get: {
        operationId: 'listThings',
        tags: ['things'],
        summary: 'List things',
        parameters: [
          { name: 'shopId', in: 'path', required: true, schema: { type: 'string', minLength: 1 } },
          { name: 'id', in: 'path', required: true, schema: { type: 'string', minLength: 1 } },
          { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 1 } },
          { name: 'page', in: 'query', required: false, schema: { type: 'string' } },
          {
            name: 'idempotency-key',
            in: 'header',
            required: true,
            schema: { type: 'string', minLength: 1, maxLength: 200 },
          },
          { name: 'x-trace', in: 'header', required: false, schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'The things' } },
      },
    });
  });

  it('marks a path parameter required even when its params field is optional, as OpenAPI demands', () => {
    const operation = thingOperation({ path: '/things/{id}', params: z.object({ id: z.string().optional() }) });

    const document = buildOpenApiDocument(MINIMAL_INFO, [operation]);

    expect(document.paths['/things/{id}']).toStrictEqual({
      get: {
        operationId: 'listThings',
        tags: ['things'],
        summary: 'List things',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'The things' } },
      },
    });
  });
});

describe('buildOpenApiDocument: request body (io input) and responses (io output)', () => {
  // `.default()` is optional on input and always present on output; z.object strips extra keys, so only the
  // output shape promises `additionalProperties: false`.
  const Settings = z.object({ pageSize: z.int().min(1).max(50).default(20) });

  it('describes the same schema as input in requestBody and as output in a response', () => {
    const operation = thingOperation({
      method: 'PUT',
      operationId: 'putSettings',
      path: '/settings',
      body: Settings,
      responses: { 200: { description: 'Saved settings', schema: Settings } },
    });

    const document = buildOpenApiDocument(MINIMAL_INFO, [operation]);

    expect(document.paths['/settings']).toStrictEqual({
      put: {
        operationId: 'putSettings',
        tags: ['things'],
        summary: 'List things',
        requestBody: {
          required: true,
          content: {
            [JSON_CONTENT_TYPE]: {
              schema: {
                type: 'object',
                properties: { pageSize: { default: 20, type: 'integer', minimum: 1, maximum: 50 } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Saved settings',
            content: {
              [JSON_CONTENT_TYPE]: {
                schema: {
                  type: 'object',
                  properties: { pageSize: { default: 20, type: 'integer', minimum: 1, maximum: 50 } },
                  required: ['pageSize'],
                  additionalProperties: false,
                },
              },
            },
          },
        },
      },
    });
  });

  it('describes ProblemDetails under its own content type, with response headers and examples', () => {
    const operation = thingOperation({
      responses: {
        401: {
          description: 'Unauthorized',
          contentType: PROBLEM_CONTENT_TYPE,
          schema: ProblemDetails,
          headers: { 'WWW-Authenticate': { description: 'the auth challenge', schema: z.literal(TOKEN_TYPE_BEARER) } },
          examples: {
            MISSING_TOKEN: {
              value: {
                type: 'about:blank',
                title: 'Unauthorized',
                status: 401,
                code: 'UNAUTHORIZED',
                requestId: 'req-1',
              },
            },
          },
        },
      },
    });

    const document = buildOpenApiDocument(MINIMAL_INFO, [operation]);

    expect(document.paths['/things']).toStrictEqual({
      get: {
        operationId: 'listThings',
        tags: ['things'],
        summary: 'List things',
        responses: {
          '401': {
            description: 'Unauthorized',
            headers: {
              'WWW-Authenticate': {
                description: 'the auth challenge',
                schema: { type: 'string', const: TOKEN_TYPE_BEARER },
              },
            },
            content: {
              [PROBLEM_CONTENT_TYPE]: {
                schema: PROBLEM_DETAILS_REF,
                examples: {
                  MISSING_TOKEN: {
                    value: {
                      type: 'about:blank',
                      title: 'Unauthorized',
                      status: 401,
                      code: 'UNAUTHORIZED',
                      requestId: 'req-1',
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    expect(document.components.schemas).toStrictEqual({ ProblemDetails: PROBLEM_DETAILS_JSON });
  });

  it('marks a response header required when its spec says so, and leaves the flag out otherwise', () => {
    const operation = thingOperation({
      responses: {
        200: {
          description: 'The things',
          headers: {
            'Retry-After': { description: 'always sent', required: true, schema: z.literal('1') },
            'x-trace': { description: 'sometimes sent', schema: z.string() },
          },
        },
      },
    });

    const document = buildOpenApiDocument(MINIMAL_INFO, [operation]);

    expect(document.paths['/things']?.get?.responses['200']).toStrictEqual({
      description: 'The things',
      headers: {
        'Retry-After': { description: 'always sent', required: true, schema: { type: 'string', const: '1' } },
        'x-trace': { description: 'sometimes sent', schema: { type: 'string' } },
      },
    });
  });

  it('gives a response without a schema no content, so a 204 has no body', () => {
    const operation = thingOperation({
      method: 'DELETE',
      responses: {
        204: { description: 'Deleted' },
        404: { description: 'Missing', schema: z.object({ id: z.string() }) },
      },
    });

    const document = buildOpenApiDocument(MINIMAL_INFO, [operation]);

    expect(document.paths['/things']).toStrictEqual({
      delete: {
        operationId: 'listThings',
        tags: ['things'],
        summary: 'List things',
        responses: {
          '204': { description: 'Deleted' },
          '404': {
            description: 'Missing',
            content: {
              [JSON_CONTENT_TYPE]: {
                schema: {
                  type: 'object',
                  properties: { id: { type: 'string' } },
                  required: ['id'],
                  additionalProperties: false,
                },
              },
            },
          },
        },
      },
    });
  });
});

describe('buildOpenApiDocument: the result is plain, valid JSON', () => {
  const Thing = z.object({ id: z.int().min(1).max(1000), name: z.string() });
  const operations: readonly OperationSpec[] = [
    thingOperation({
      query: StrictPageQuery,
      responses: { 200: { description: 'The things', schema: z.array(Thing) } },
    }),
    thingOperation({
      method: 'POST',
      operationId: 'createThing',
      headers: z.object({ 'idempotency-key': z.string().min(1) }),
      body: z.object({ name: z.string().min(1) }),
      security: [{ bearerAuth: [] }],
      responses: {
        201: { description: 'Created', schema: Thing },
        401: { description: 'Unauthorized', contentType: PROBLEM_CONTENT_TYPE, schema: ProblemDetails },
      },
    }),
    thingOperation({
      method: 'DELETE',
      path: '/things/{id}',
      operationId: 'deleteThing',
      params: StrictIdParam,
      security: [],
      responses: { 204: { description: 'Deleted' } },
    }),
  ];
  const info: ApiDocumentInfo = {
    ...MINIMAL_INFO,
    servers: [{ url: '/' }],
    tags: [{ name: 'things' }],
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
    security: [{ bearerAuth: [] }],
  };

  it('survives a JSON round trip unchanged: no undefined fields, no Zod objects', () => {
    const document = buildOpenApiDocument(info, operations);

    expect(JSON.parse(JSON.stringify(document))).toStrictEqual(document);
  });

  it.each(['$schema', '$id', '$defs'])('leaves no %s anywhere in the document', (key) => {
    const document = buildOpenApiDocument(info, operations);

    expect(jsonKeyPaths(document, key)).toEqual([]);
  });

  it('passes @readme/openapi-parser validation', async () => {
    const document = buildOpenApiDocument(info, operations);

    expect(await openApiProblems(document)).toEqual([]);
  });
});
