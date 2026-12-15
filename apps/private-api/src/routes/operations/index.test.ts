import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  API_KEY_HEADER,
  ChangeOrderStatusRequest,
  CreateProductRequest,
  UpdateProductPriceRequest,
} from '@orders/contracts';
import {
  DOCS_UI_PATH,
  JSON_BODY_PROBLEMS,
  PROBLEM_CODE,
  LIVENESS_ROUTES,
  OPENAPI_JSON_PATH,
  PATH_PARAMETER_PROBLEMS,
  StrictIdParam,
  docsRouteKeys,
} from '@orders/core/http';
import type { OperationSpec } from '@orders/core/http';
import {
  EXAMPLE_REQUEST_ID,
  JSON_CONTENT_TYPE,
  PROBLEM_CONTENT_TYPE,
  PROBLEM_TYPE,
  documentFileDrift,
  expectProblem,
  expectUnauthorizedProblem,
  openApiExampleFailures,
  openApiProblems,
  openApiSchemaGaps,
  routeKey,
  toOpenApiPath,
} from '@orders/core/testing';
import { EXPECTED_API_KEY_CHALLENGE, TEST_API_KEY } from '../../testing/api-key/index.ts';
import { buildTestApp } from '../../testing/build-test-app/index.ts';
import { OptionalIdempotencyKeyHeader, StatusPageQuery } from '../request-schemas/index.ts';
import { OPENAPI_FILE, PRIVATE_API_OPERATIONS, UNDOCUMENTED_ROUTES, privateApiDocument } from './index.ts';

const testApp = buildTestApp();
const registeredRoutes = testApp.routes;

beforeAll(async () => {
  await testApp.app.ready();
});

afterAll(async () => {
  await testApp.close();
});

function operation(operationId: string): OperationSpec | undefined {
  return PRIVATE_API_OPERATIONS.find((candidate) => candidate.operationId === operationId);
}

describe('PRIVATE_API_OPERATIONS covers the app (onRoute)', () => {
  it('describes exactly the routes the app registers, but the undocumented ones and the HEAD Fastify adds', () => {
    const documented = registeredRoutes.filter(
      (route) => route.method !== 'HEAD' && !UNDOCUMENTED_ROUTES.includes(routeKey(route)),
    );

    expect(documented.map((route) => `${route.method} ${toOpenApiPath(route.url)}`).toSorted()).toEqual(
      PRIVATE_API_OPERATIONS.map((spec) => `${spec.method} ${spec.path}`).toSorted(),
    );
  });

  it('sees HEAD only where Fastify adds it, beside each GET', () => {
    const api = registeredRoutes.filter((route) => !UNDOCUMENTED_ROUTES.includes(routeKey(route)));
    const heads = api.filter((route) => route.method === 'HEAD').map((route) => route.url);

    expect(heads.toSorted()).toEqual(
      api
        .filter((route) => route.method === 'GET')
        .map((route) => route.url)
        .toSorted(),
    );
  });

  it('leaves out only the liveness probe and the docs routes', () => {
    expect(UNDOCUMENTED_ROUTES).toEqual([...LIVENESS_ROUTES, ...docsRouteKeys({ ui: false })]);
  });

  it('names the operations verb + entity, once each', () => {
    expect(PRIVATE_API_OPERATIONS.map((spec) => spec.operationId)).toEqual([
      'getReadiness',
      'createProduct',
      'changeProductPrice',
      'listOrdersByStatus',
      'getOrder',
      'getOrderStatusHistory',
      'changeOrderStatus',
    ]);
  });
});

describe('PRIVATE_API_OPERATIONS uses the schema instances the handlers parse with', () => {
  it.each([
    ['createProduct', CreateProductRequest],
    ['changeProductPrice', UpdateProductPriceRequest],
    ['changeOrderStatus', ChangeOrderStatusRequest],
  ] as const)('%s documents its body with the handler schema', (operationId, schema) => {
    expect(operation(operationId)?.body).toBe(schema);
  });

  it.each(['changeProductPrice', 'getOrder', 'getOrderStatusHistory', 'changeOrderStatus'])(
    '%s documents its path with StrictIdParam',
    (operationId) => {
      expect(operation(operationId)?.params).toBe(StrictIdParam);
    },
  );

  it('listOrdersByStatus documents its query with StatusPageQuery', () => {
    expect(operation('listOrdersByStatus')?.query).toBe(StatusPageQuery);
  });

  it('createProduct documents its optional Idempotency-Key with OptionalIdempotencyKeyHeader', () => {
    expect(operation('createProduct')?.headers?.shape['idempotency-key']).toBe(
      OptionalIdempotencyKeyHeader.shape['idempotency-key'],
    );
  });
});

describe('privateApiDocument', () => {
  const document = privateApiDocument();

  it('is a valid OpenAPI 3.1 document', async () => {
    expect(await openApiProblems(document)).toEqual([]);
  });

  it('leaves no schema, parameter or header undescribed', () => {
    expect(openApiSchemaGaps(document)).toEqual([]);
  });

  it('carries only examples that pass their own schema', async () => {
    expect(await openApiExampleFailures(document)).toEqual([]);
  });

  it('takes info.version from the package.json of the app', () => {
    expect(document.info).toEqual({
      title: 'Orders Lab private API',
      version: '0.0.0',
      description: expect.any(String),
    });
  });

  it('asks for the x-api-key on every operation but /ready', () => {
    const open = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.values(item)
        .filter((spec) => spec?.security !== undefined)
        .map((spec) => [path, spec?.security]),
    );

    expect(document.security).toEqual([{ apiKeyAuth: [] }]);
    expect(open).toEqual([['/ready', []]]);
  });

  it('gives every keyed 401 the challenge the hook sends, as a required header', () => {
    const keyed = PRIVATE_API_OPERATIONS.filter((spec) => spec.security === undefined);

    const challenges = keyed.map((spec) => {
      const header = spec.responses[401]?.headers?.['WWW-Authenticate'];
      return [spec.operationId, header?.required, header?.schema.safeParse(EXPECTED_API_KEY_CHALLENGE).success];
    });

    expect(challenges).toEqual([
      ['createProduct', true, true],
      ['changeProductPrice', true, true],
      ['listOrdersByStatus', true, true],
      ['getOrder', true, true],
      ['getOrderStatusHistory', true, true],
      ['changeOrderStatus', true, true],
    ]);
  });

  it('documents the keyed replay of createProduct: 200 with the product created first, 409 IDEMPOTENCY_CONFLICT', () => {
    const responses = document.paths['/products']?.post?.responses;

    expect(Object.keys(responses ?? {}).toSorted()).toEqual([
      '200',
      '201',
      '400',
      '401',
      '409',
      '413',
      '415',
      '429',
      '500',
      '503',
    ]);
    expect(responses?.[200]).toMatchObject({
      content: { [JSON_CONTENT_TYPE]: { schema: { $ref: '#/components/schemas/ProductDto' } } },
    });
    expect(responses?.[409]).toMatchObject({
      content: {
        [PROBLEM_CONTENT_TYPE]: {
          examples: {
            [PROBLEM_CODE.idempotencyConflict]: {
              value: {
                type: PROBLEM_TYPE,
                title: 'Conflict',
                status: 409,
                code: PROBLEM_CODE.idempotencyConflict,
                requestId: EXAMPLE_REQUEST_ID,
              },
            },
          },
        },
      },
    });
    expect(Object.keys(responses?.[409]?.content?.[PROBLEM_CONTENT_TYPE]?.examples ?? {})).toEqual([
      PROBLEM_CODE.idempotencyConflict,
    ]);
  });

  it('documents 500 on every operation and 503 with Retry-After on every operation but /ready', () => {
    expect(PRIVATE_API_OPERATIONS.filter((spec) => spec.responses[500] === undefined)).toEqual([]);
    expect(
      PRIVATE_API_OPERATIONS.filter((spec) => spec.responses[503]?.headers?.['Retry-After'] === undefined).map(
        (spec) => spec.operationId,
      ),
    ).toEqual(['getReadiness']);
  });

  it.each([
    ['a body', (spec: OperationSpec) => spec.body !== undefined, JSON_BODY_PROBLEMS],
    ['path parameters', (spec: OperationSpec) => spec.params !== undefined, PATH_PARAMETER_PROBLEMS],
  ] as const)(
    'lists, on every operation with %s, every code the framework answers it with',
    (_case, applies, codesByStatus) => {
      const specs = PRIVATE_API_OPERATIONS.filter(applies);
      const missing = specs.flatMap((spec) =>
        Object.entries(codesByStatus).flatMap(([status, codes]) =>
          codes
            .filter((code) => spec.responses[Number(status)]?.examples?.[code] === undefined)
            .map((code) => `${spec.operationId} ${status} ${code}`),
        ),
      );

      expect([specs.length > 0, missing]).toEqual([true, []]);
    },
  );
});

describe('the committed openapi.json and the docs routes', () => {
  it('equals the generated document (on failure: run `pnpm openapi:update` and commit the file)', () => {
    expect(documentFileDrift(OPENAPI_FILE, privateApiDocument())).toBeUndefined();
  });

  it('is what GET /openapi.json serves with the key', async () => {
    const committed: unknown = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8'));
    const response = await testApp.app.inject({
      method: 'GET',
      url: OPENAPI_JSON_PATH,
      headers: { [API_KEY_HEADER]: TEST_API_KEY },
    });

    expect([response.statusCode, response.json()]).toEqual([200, committed]);
  });

  it('refuses GET /openapi.json without the key, with the API key challenge', async () => {
    const response = await testApp.app.inject({ method: 'GET', url: OPENAPI_JSON_PATH });

    expectUnauthorizedProblem(response, { url: OPENAPI_JSON_PATH, challenge: EXPECTED_API_KEY_CHALLENGE });
  });

  it('serves no Swagger UI', async () => {
    const response = await testApp.app.inject({
      method: 'GET',
      url: DOCS_UI_PATH,
      headers: { [API_KEY_HEADER]: TEST_API_KEY },
    });

    expectProblem(response, 404, 'ROUTE_NOT_FOUND');
  });
});
