import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CreateOrderRequest,
  IdempotencyKeyHeader,
  LoginRequest,
  LogoutRequest,
  OrderDto,
  RefreshRequest,
  RegisterRequest,
} from '@orders/contracts';
import {
  DOCS_UI_PATH,
  JSON_BODY_PROBLEMS,
  LIVENESS_ROUTES,
  OPENAPI_JSON_PATH,
  PATH_PARAMETER_PROBLEMS,
  docsRouteKeys,
  StrictIdParam,
  StrictPageQuery,
} from '@orders/core/http';
import type { OperationSpec } from '@orders/core/http';
import {
  documentFileDrift,
  openApiExampleFailures,
  openApiProblems,
  openApiSchemaGaps,
  routeKey,
  toOpenApiPath,
} from '@orders/core/testing';
import { BEARER_CHALLENGE } from '../../auth/authenticate/index.ts';
import { buildTestApp } from '../../testing/build-test-app/index.ts';
import { OPENAPI_FILE, PUBLIC_API_OPERATIONS, UNDOCUMENTED_ROUTES, publicApiDocument } from './index.ts';

const testApp = buildTestApp();
const registeredRoutes = testApp.routes;

beforeAll(async () => {
  await testApp.app.ready();
});

afterAll(async () => {
  await testApp.close();
});

function operation(operationId: string): OperationSpec | undefined {
  return PUBLIC_API_OPERATIONS.find((candidate) => candidate.operationId === operationId);
}

describe('PUBLIC_API_OPERATIONS covers the app (onRoute)', () => {
  it('describes exactly the routes the app registers, but the undocumented ones and the HEAD Fastify adds', () => {
    const documented = registeredRoutes.filter(
      (route) => route.method !== 'HEAD' && !UNDOCUMENTED_ROUTES.includes(routeKey(route)),
    );

    expect(documented.map((route) => `${route.method} ${toOpenApiPath(route.url)}`).toSorted()).toEqual(
      PUBLIC_API_OPERATIONS.map((spec) => `${spec.method} ${spec.path}`).toSorted(),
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
    expect(UNDOCUMENTED_ROUTES).toEqual([...LIVENESS_ROUTES, ...docsRouteKeys({ ui: true })]);
  });

  it('names the operations verb + entity, once each', () => {
    expect(PUBLIC_API_OPERATIONS.map((spec) => spec.operationId)).toEqual([
      'getReadiness',
      'registerUser',
      'loginUser',
      'refreshTokens',
      'logoutUser',
      'listProducts',
      'getProduct',
      'createOrder',
      'listUserOrders',
      'getOrder',
      'getOrderStatusHistory',
    ]);
  });
});

describe('PUBLIC_API_OPERATIONS uses the schema instances the handlers parse with', () => {
  it.each([
    ['registerUser', RegisterRequest],
    ['loginUser', LoginRequest],
    ['refreshTokens', RefreshRequest],
    ['logoutUser', LogoutRequest],
    ['createOrder', CreateOrderRequest],
  ] as const)('%s documents its body with the handler schema', (operationId, schema) => {
    expect(operation(operationId)?.body).toBe(schema);
  });

  it.each(['getProduct', 'getOrder', 'getOrderStatusHistory'])(
    '%s documents its path with StrictIdParam',
    (operationId) => {
      expect(operation(operationId)?.params).toBe(StrictIdParam);
    },
  );

  it('listUserOrders documents its query with StrictPageQuery', () => {
    expect(operation('listUserOrders')?.query).toBe(StrictPageQuery);
  });

  it('createOrder documents the Idempotency-Key header with the field the handler parses', () => {
    expect(operation('createOrder')?.headers?.shape['idempotency-key']).toBe(
      IdempotencyKeyHeader.shape['idempotency-key'],
    );
  });
});

describe('publicApiDocument', () => {
  const document = publicApiDocument();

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
      title: 'Orders Lab public API',
      version: '0.0.0',
      description: expect.any(String),
    });
  });

  it('asks for the bearer token on /orders* only', () => {
    const security = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.values(item).map((spec) => [path, spec?.security]),
    );

    expect(document.security).toEqual([{ bearerAuth: [] }]);
    expect(security).toEqual([
      ['/ready', []],
      ['/auth/register', []],
      ['/auth/login', []],
      ['/auth/refresh', []],
      ['/auth/logout', []],
      ['/products', []],
      ['/products/{id}', []],
      ['/orders', undefined],
      ['/orders', undefined],
      ['/orders/{id}', undefined],
      ['/orders/{id}/history', undefined],
    ]);
  });

  it('gives every bearer 401 the challenge the hook sends, as a required header', () => {
    const challenges = PUBLIC_API_OPERATIONS.filter((spec) => spec.security === undefined).map((spec) => {
      const header = spec.responses[401]?.headers?.['WWW-Authenticate'];
      return [spec.operationId, header?.required, header?.schema.safeParse(BEARER_CHALLENGE).success];
    });

    expect(challenges).toEqual([
      ['createOrder', true, true],
      ['listUserOrders', true, true],
      ['getOrder', true, true],
      ['getOrderStatusHistory', true, true],
    ]);
  });

  it('documents 500 on every operation and 503 with Retry-After on every operation but /ready', () => {
    expect(PUBLIC_API_OPERATIONS.filter((spec) => spec.responses[500] === undefined)).toEqual([]);
    expect(
      PUBLIC_API_OPERATIONS.filter((spec) => spec.responses[503]?.headers?.['Retry-After'] === undefined).map(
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
      const specs = PUBLIC_API_OPERATIONS.filter(applies);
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

  it('answers a repeated POST /orders with 200 and a new one with 201, both an OrderDto', () => {
    const responses = operation('createOrder')?.responses;

    expect([responses?.[200]?.schema, responses?.[201]?.schema]).toEqual([OrderDto, OrderDto]);
    expect(responses?.[409]?.examples).toHaveProperty('IDEMPOTENCY_CONFLICT');
  });
});

describe('the committed openapi.json and the docs routes', () => {
  it('equals the generated document (on failure: run `pnpm openapi:update` and commit the file)', () => {
    expect(documentFileDrift(OPENAPI_FILE, publicApiDocument())).toBeUndefined();
  });

  it('is what GET /openapi.json serves, without a token', async () => {
    const committed: unknown = JSON.parse(readFileSync(OPENAPI_FILE, 'utf8'));
    const response = await testApp.app.inject({ method: 'GET', url: OPENAPI_JSON_PATH });

    expect([response.statusCode, response.json()]).toEqual([200, committed]);
  });

  it('renders Swagger UI on /docs, without a token, reading the same document', async () => {
    const page = await testApp.app.inject({ method: 'GET', url: DOCS_UI_PATH });
    const uiDocument = await testApp.app.inject({ method: 'GET', url: `${DOCS_UI_PATH}/json` });

    expect([page.statusCode, page.headers['content-type'], uiDocument.json()]).toEqual([
      200,
      'text/html; charset=utf-8',
      publicApiDocument(),
    ]);
  });
});
