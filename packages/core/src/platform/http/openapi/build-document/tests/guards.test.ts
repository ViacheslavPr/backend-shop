import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { StrictIdParam, buildOpenApiDocument } from '../../../../../http.ts';
import type { ApiDocumentInfo, OperationSpec } from '../../../../../http.ts';

const INFO: ApiDocumentInfo = { title: 'Guards', version: '0.0.1' };
const NON_EMPTY = z.string().min(1);

function operation(overrides: Partial<OperationSpec>): OperationSpec {
  return {
    method: 'GET',
    path: '/things',
    operationId: 'getThing',
    tags: ['things'],
    summary: 'Get',
    responses: { 200: { description: 'OK' } },
    ...overrides,
  };
}

describe('buildOpenApiDocument: operationId is unique', () => {
  it('accepts two operations with distinct ids on one path', () => {
    const document = buildOpenApiDocument(INFO, [
      operation({}),
      operation({ method: 'POST', operationId: 'createThing' }),
    ]);

    expect(Object.keys(document.paths['/things'] ?? {})).toEqual(['get', 'post']);
  });

  it('throws on a repeated operationId on different paths', () => {
    expect(() => buildOpenApiDocument(INFO, [operation({}), operation({ path: '/other' })])).toThrow(
      /^Duplicate operationId "getThing"$/,
    );
  });

  it('throws on a repeated operationId on the same path with another method', () => {
    expect(() => buildOpenApiDocument(INFO, [operation({}), operation({ method: 'DELETE' })])).toThrow(
      /^Duplicate operationId "getThing"$/,
    );
  });
});

describe('buildOpenApiDocument: one operation per method and path', () => {
  it('throws when two operations share a method and a path, naming both operationIds in order', () => {
    const operations = [
      operation({ path: '/x', operationId: 'a' }),
      operation({ path: '/x', operationId: 'b', summary: 'Second' }),
    ];

    expect(() => buildOpenApiDocument(INFO, operations)).toThrow(new Error('Duplicate operation GET /x ("a", "b")'));
  });

  it('names the method of the clash, not only GET', () => {
    const operations = [
      operation({ method: 'DELETE', path: '/x/{id}', operationId: 'removeX', params: StrictIdParam }),
      operation({ method: 'DELETE', path: '/x/{id}', operationId: 'dropX', params: StrictIdParam }),
    ];

    expect(() => buildOpenApiDocument(INFO, operations)).toThrow(
      new Error('Duplicate operation DELETE /x/{id} ("removeX", "dropX")'),
    );
  });

  it('keeps both operations when the path is the same and the method differs', () => {
    const document = buildOpenApiDocument(INFO, [
      operation({ path: '/x', operationId: 'a' }),
      operation({ method: 'POST', path: '/x', operationId: 'b' }),
    ]);

    expect(document.paths).toStrictEqual({
      '/x': {
        get: { operationId: 'a', tags: ['things'], summary: 'Get', responses: { '200': { description: 'OK' } } },
        post: { operationId: 'b', tags: ['things'], summary: 'Get', responses: { '200': { description: 'OK' } } },
      },
    });
  });
});

// `.meta({ id })` on the object turns its JSON into a bare `$ref`, so it has no properties to unfold into parameters.
describe('buildOpenApiDocument: a parameter object must not carry a meta id', () => {
  const FieldId = z.string().min(1).meta({ id: 'ParameterFieldId' });

  it.each([
    ['params', { path: '/x/{b}/{a}', params: z.object({ b: NON_EMPTY, a: NON_EMPTY }).meta({ id: 'ParamsObject' }) }],
    ['query', { query: z.object({ b: NON_EMPTY, a: NON_EMPTY }).meta({ id: 'QueryObject' }) }],
    ['headers', { headers: z.object({ b: NON_EMPTY, a: NON_EMPTY }).meta({ id: 'HeadersObject' }) }],
  ] as const)('throws when the %s object has an id', (part, overrides) => {
    expect(() => buildOpenApiDocument(INFO, [operation(overrides)])).toThrow(
      new Error(
        `Operation "getThing": ${part} schema emits [] but declares [a, b]; a parameter object must not carry .meta({ id })`,
      ),
    );
  });

  it('throws for StrictIdParam given an id, although its shape satisfies the path guard', () => {
    const params = StrictIdParam.meta({ id: 'StrictIdParamObject' });

    expect(() => buildOpenApiDocument(INFO, [operation({ path: '/things/{id}', params })])).toThrow(
      new Error(
        'Operation "getThing": params schema emits [] but declares [id]; a parameter object must not carry .meta({ id })',
      ),
    );
  });

  it.each([
    {
      part: 'params',
      location: 'path',
      path: '/x/{b}/{a}',
      overrides: { path: '/x/{b}/{a}', params: z.object({ b: NON_EMPTY, a: NON_EMPTY }) },
    },
    {
      part: 'query',
      location: 'query',
      path: '/things',
      overrides: { query: z.object({ b: NON_EMPTY, a: NON_EMPTY }) },
    },
    {
      part: 'headers',
      location: 'header',
      path: '/things',
      overrides: { headers: z.object({ b: NON_EMPTY, a: NON_EMPTY }) },
    },
  ] as const)(
    'unfolds the same $part object without an id into $location parameters',
    ({ location, path, overrides }) => {
      const document = buildOpenApiDocument(INFO, [operation(overrides)]);

      expect(document.paths[path]?.get?.parameters).toStrictEqual([
        { name: 'b', in: location, required: true, schema: { type: 'string', minLength: 1 } },
        { name: 'a', in: location, required: true, schema: { type: 'string', minLength: 1 } },
      ]);
      expect(document.components.schemas).toStrictEqual({});
    },
  );

  it.each([
    {
      part: 'params',
      location: 'path',
      path: '/x/{b}/{a}',
      overrides: { path: '/x/{b}/{a}', params: z.object({ b: NON_EMPTY, a: FieldId }) },
    },
    { part: 'query', location: 'query', path: '/things', overrides: { query: z.object({ b: NON_EMPTY, a: FieldId }) } },
    {
      part: 'headers',
      location: 'header',
      path: '/things',
      overrides: { headers: z.object({ b: NON_EMPTY, a: FieldId }) },
    },
  ] as const)(
    'accepts an id on a single $part field and references it from the $location parameter',
    ({ location, path, overrides }) => {
      const document = buildOpenApiDocument(INFO, [operation(overrides)]);

      expect(document.paths[path]?.get?.parameters).toStrictEqual([
        { name: 'b', in: location, required: true, schema: { type: 'string', minLength: 1 } },
        { name: 'a', in: location, required: true, schema: { $ref: '#/components/schemas/ParameterFieldId' } },
      ]);
      expect(document.components.schemas).toStrictEqual({ ParameterFieldId: { type: 'string', minLength: 1 } });
    },
  );
});

describe('buildOpenApiDocument: {param} names in the path equal the params keys', () => {
  it.each([
    ['/things/{id}', undefined, 'Operation "getThing": path "/things/{id}" names parameters [id] but params has []'],
    ['/things', StrictIdParam, 'Operation "getThing": path "/things" names parameters [] but params has [id]'],
    [
      '/things/{thingId}',
      StrictIdParam,
      'Operation "getThing": path "/things/{thingId}" names parameters [thingId] but params has [id]',
    ],
    [
      '/a/{x}/b/{y}',
      z.object({ x: NON_EMPTY }),
      'Operation "getThing": path "/a/{x}/b/{y}" names parameters [x, y] but params has [x]',
    ],
    [
      '/a/{x}',
      z.object({ y: NON_EMPTY, x: NON_EMPTY }),
      'Operation "getThing": path "/a/{x}" names parameters [x] but params has [x, y]',
    ],
  ] as const)('rejects path %s with params %#', (path, params, message) => {
    expect(() => buildOpenApiDocument(INFO, [operation({ path, params })])).toThrow(new Error(message));
  });

  it('accepts params whose keys match the path names in another order', () => {
    const document = buildOpenApiDocument(INFO, [
      operation({ path: '/a/{x}/b/{y}', params: z.object({ y: NON_EMPTY, x: NON_EMPTY }) }),
    ]);

    expect(document.paths['/a/{x}/b/{y}']).toStrictEqual({
      get: {
        operationId: 'getThing',
        tags: ['things'],
        summary: 'Get',
        parameters: [
          { name: 'y', in: 'path', required: true, schema: { type: 'string', minLength: 1 } },
          { name: 'x', in: 'path', required: true, schema: { type: 'string', minLength: 1 } },
        ],
        responses: { '200': { description: 'OK' } },
      },
    });
  });

  it('accepts a path with no parameters and no params', () => {
    const document = buildOpenApiDocument(INFO, [operation({})]);

    expect(document.paths).toStrictEqual({
      '/things': {
        get: { operationId: 'getThing', tags: ['things'], summary: 'Get', responses: { '200': { description: 'OK' } } },
      },
    });
  });
});
