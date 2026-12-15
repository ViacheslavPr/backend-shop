import { z } from 'zod';
import {
  API_KEY_HEADER,
  ChangeOrderStatusRequest,
  CreateProductRequest,
  OrderDto,
  OrderPageDto,
  OrderStatusHistoryDto,
  ProductDto,
  ReadinessResponse,
  UpdateProductPriceRequest,
} from '@orders/contracts';
import {
  JSON_BODY_PROBLEMS,
  LIVENESS_ROUTES,
  PATH_PARAMETER_PROBLEMS,
  PROBLEM_CODE,
  StrictIdParam,
  buildOpenApiDocument,
  combineProblemCodes,
  docsRouteKeys,
  packageVersion,
  problemResponses,
  serverProblemResponses,
  withRateLimit,
  withRequestId,
} from '@orders/core/http';
import type {
  ApiDocumentInfo,
  OpenApiDocument,
  OperationSpec,
  ProblemCodesByStatus,
  ResponseHeaderSpec,
} from '@orders/core/http';
import { API_KEY_CHALLENGE } from '../../auth/require-api-key/index.ts';
import { OptionalIdempotencyKeyHeader, StatusPageQuery } from '../request-schemas/index.ts';

/** Routes the document leaves out: /health is infrastructure (liveness), the docs routes serve the document itself. */
export const UNDOCUMENTED_ROUTES: readonly string[] = [...LIVENESS_ROUTES, ...docsRouteKeys({ ui: false })];

/** The committed document (`pnpm openapi:update` writes it; a test keeps it equal to the generated one). */
export const OPENAPI_FILE = new URL('../../../openapi.json', import.meta.url);

const API_KEY_CHALLENGE_HEADER: Readonly<Record<string, ResponseHeaderSpec>> = {
  'WWW-Authenticate': {
    description: 'The ApiKey challenge (RFC 9110 11.6.1): names the header that carries the key.',
    required: true,
    schema: z.literal(API_KEY_CHALLENGE),
  },
};

// Every route but the probes sits behind the key hook, which answers 401 before the handler runs.
function keyedProblems(...codeSets: readonly ProblemCodesByStatus[]): OperationSpec['responses'] {
  return serverProblemResponses(combineProblemCodes(...codeSets, { 401: [PROBLEM_CODE.unauthorized] }), {
    401: API_KEY_CHALLENGE_HEADER,
  });
}

const PRODUCT_OPERATIONS: readonly OperationSpec[] = [
  {
    method: 'POST',
    path: '/products',
    operationId: 'createProduct',
    tags: ['products'],
    summary: 'Add a product to the catalog',
    description:
      'Writes a product.created event in the same transaction; the cached product list is dropped. The Idempotency-Key is optional (back-office clients that never send it keep working); when sent, it makes a retry safe: the same key and body answer 200 with the product created first.',
    headers: OptionalIdempotencyKeyHeader,
    body: CreateProductRequest,
    responses: {
      201: { description: 'The new product', schema: ProductDto },
      200: {
        description: 'A retry with the same Idempotency-Key and body: the product created first',
        schema: ProductDto,
      },
      ...keyedProblems(JSON_BODY_PROBLEMS, { 409: [PROBLEM_CODE.idempotencyConflict] }),
    },
  },
  {
    method: 'PATCH',
    path: '/products/{id}/price',
    operationId: 'changeProductPrice',
    tags: ['products'],
    summary: 'Change the price of a product',
    description:
      'Writes a product.price_changed event in the same transaction when the price changes (an unchanged price writes nothing); orders already placed keep their prices.',
    params: StrictIdParam,
    body: UpdateProductPriceRequest,
    responses: {
      200: { description: 'The product with its new price', schema: ProductDto },
      ...keyedProblems(PATH_PARAMETER_PROBLEMS, JSON_BODY_PROBLEMS, { 404: [PROBLEM_CODE.notFound] }),
    },
  },
];

const ORDER_OPERATIONS: readonly OperationSpec[] = [
  {
    method: 'GET',
    path: '/orders',
    operationId: 'listOrdersByStatus',
    tags: ['orders'],
    summary: 'List the orders of every user in one status, newest first',
    query: StatusPageQuery,
    responses: {
      200: { description: 'One page of orders', schema: OrderPageDto },
      ...keyedProblems({ 400: [PROBLEM_CODE.validationFailed, PROBLEM_CODE.invalidCursor] }),
    },
  },
  {
    method: 'GET',
    path: '/orders/{id}',
    operationId: 'getOrder',
    tags: ['orders'],
    summary: 'Get any order',
    params: StrictIdParam,
    responses: {
      200: { description: 'The order', schema: OrderDto },
      ...keyedProblems(PATH_PARAMETER_PROBLEMS, { 404: [PROBLEM_CODE.notFound] }),
    },
  },
  {
    method: 'GET',
    path: '/orders/{id}/history',
    operationId: 'getOrderStatusHistory',
    tags: ['orders'],
    summary: 'Get the status history of any order, oldest first',
    params: StrictIdParam,
    responses: {
      200: { description: 'Every status change', schema: OrderStatusHistoryDto },
      ...keyedProblems(PATH_PARAMETER_PROBLEMS, { 404: [PROBLEM_CODE.notFound] }),
    },
  },
  {
    method: 'POST',
    path: '/orders/{id}/status',
    operationId: 'changeOrderStatus',
    tags: ['orders'],
    summary: 'Move an order to its next status',
    description: 'Writes the history entry and an order.status_changed event in the same transaction.',
    params: StrictIdParam,
    body: ChangeOrderStatusRequest,
    responses: {
      200: { description: 'The order in its new status', schema: OrderDto },
      ...keyedProblems(PATH_PARAMETER_PROBLEMS, JSON_BODY_PROBLEMS, {
        404: [PROBLEM_CODE.notFound],
        409: [PROBLEM_CODE.invalidStatusTransition, PROBLEM_CODE.concurrentModification],
      }),
    },
  },
];

const READINESS_OPERATION: OperationSpec = {
  method: 'GET',
  path: '/ready',
  operationId: 'getReadiness',
  tags: ['health'],
  summary: 'Readiness probe',
  description: 'Outside the key check. Ready when the database answers; the cache is only reported. Every call checks.',
  security: [],
  responses: {
    200: { description: 'Ready to serve', schema: ReadinessResponse },
    503: { description: 'Not ready: the database is down', schema: ReadinessResponse },
    ...problemResponses({ 500: [PROBLEM_CODE.internal] }),
  },
};

// Every operation but the readiness probe is rate limited (app.ts: buildApp's rateLimit option).
/** Every route of the private API but UNDOCUMENTED_ROUTES, described with the schemas its handlers parse with. */
export const PRIVATE_API_OPERATIONS: readonly OperationSpec[] = [
  READINESS_OPERATION,
  ...[...PRODUCT_OPERATIONS, ...ORDER_OPERATIONS].map(withRateLimit),
].map(withRequestId);

const PRIVATE_API_INFO: ApiDocumentInfo = {
  title: 'Orders Lab private API',
  version: packageVersion(new URL('../../../package.json', import.meta.url)),
  description:
    "Back-office API for internal services: catalog changes and every user's orders. Errors are RFC 9457 problem details (application/problem+json).",
  servers: [{ url: '/' }],
  tags: [
    { name: 'products', description: 'Catalog changes' },
    { name: 'orders', description: 'Orders of every user' },
    { name: 'health', description: 'Probes for the orchestrator' },
  ],
  securitySchemes: {
    apiKeyAuth: {
      type: 'apiKey',
      in: 'header',
      name: API_KEY_HEADER,
      description: 'The service key shared with the calling services.',
    },
  },
  security: [{ apiKeyAuth: [] }],
};

/** The OpenAPI 3.1 document of the private API. */
export function privateApiDocument(): OpenApiDocument {
  return buildOpenApiDocument(PRIVATE_API_INFO, PRIVATE_API_OPERATIONS);
}
