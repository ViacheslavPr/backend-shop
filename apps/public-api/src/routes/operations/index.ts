import { z } from 'zod';
import {
  CreateOrderRequest,
  IdempotencyKeyHeader,
  LoginRequest,
  LogoutRequest,
  OrderDto,
  OrderPageDto,
  OrderStatusHistoryDto,
  ProductDto,
  ReadinessResponse,
  RefreshRequest,
  RegisterRequest,
  TokenResponse,
} from '@orders/contracts';
import {
  JSON_BODY_PROBLEMS,
  LIVENESS_ROUTES,
  PATH_PARAMETER_PROBLEMS,
  PROBLEM_CODE,
  StrictIdParam,
  StrictPageQuery,
  buildOpenApiDocument,
  combineProblemCodes,
  docsRouteKeys,
  packageVersion,
  problemResponses,
  serverProblemResponses,
  withRateLimit,
  withRequestId,
} from '@orders/core/http';
import type { ApiDocumentInfo, OpenApiDocument, OperationSpec, ResponseHeaderSpec } from '@orders/core/http';
import { BEARER_CHALLENGE } from '../../auth/authenticate/index.ts';

/** Routes the document leaves out: /health is infrastructure (liveness), the docs routes serve the document itself. */
export const UNDOCUMENTED_ROUTES: readonly string[] = [...LIVENESS_ROUTES, ...docsRouteKeys({ ui: true })];

/** The committed document (`pnpm openapi:update` writes it; a test keeps it equal to the generated one). */
export const OPENAPI_FILE = new URL('../../../openapi.json', import.meta.url);

const PUBLIC_OPERATION: OperationSpec['security'] = [];
const ProductList = z.array(ProductDto);

const BEARER_CHALLENGE_HEADER: Readonly<Record<string, ResponseHeaderSpec>> = {
  'WWW-Authenticate': {
    description: 'The Bearer challenge (RFC 6750) of a missing, invalid or expired access token.',
    required: true,
    schema: z.literal(BEARER_CHALLENGE),
  },
};

const AUTH_OPERATIONS: readonly OperationSpec[] = [
  {
    method: 'POST',
    path: '/auth/register',
    operationId: 'registerUser',
    tags: ['auth'],
    summary: 'Create an account and start a session',
    security: PUBLIC_OPERATION,
    body: RegisterRequest,
    responses: {
      201: { description: 'Account created; the tokens of its first session', schema: TokenResponse },
      ...serverProblemResponses(combineProblemCodes(JSON_BODY_PROBLEMS, { 409: [PROBLEM_CODE.emailTaken] })),
    },
  },
  {
    method: 'POST',
    path: '/auth/login',
    operationId: 'loginUser',
    tags: ['auth'],
    summary: 'Start a session with e-mail and password',
    security: PUBLIC_OPERATION,
    body: LoginRequest,
    responses: {
      200: { description: 'The tokens of a new session', schema: TokenResponse },
      ...serverProblemResponses(combineProblemCodes(JSON_BODY_PROBLEMS, { 401: [PROBLEM_CODE.invalidCredentials] })),
    },
  },
  {
    method: 'POST',
    path: '/auth/refresh',
    operationId: 'refreshTokens',
    tags: ['auth'],
    summary: 'Trade a refresh token for a new token pair',
    description:
      'The refresh token is spent. Presenting a spent token again revokes its whole session (REFRESH_TOKEN_REUSED).',
    security: PUBLIC_OPERATION,
    body: RefreshRequest,
    responses: {
      200: { description: 'A new token pair; the session keeps its expiry', schema: TokenResponse },
      ...serverProblemResponses(
        combineProblemCodes(JSON_BODY_PROBLEMS, {
          401: [PROBLEM_CODE.invalidRefreshToken, PROBLEM_CODE.refreshTokenReused],
        }),
      ),
    },
  },
  {
    method: 'POST',
    path: '/auth/logout',
    operationId: 'logoutUser',
    tags: ['auth'],
    summary: 'End the session of a refresh token',
    description: 'Idempotent: an unknown or already revoked token also answers 204.',
    security: PUBLIC_OPERATION,
    body: LogoutRequest,
    responses: { 204: { description: 'The session is revoked' }, ...serverProblemResponses(JSON_BODY_PROBLEMS) },
  },
];

const CATALOG_OPERATIONS: readonly OperationSpec[] = [
  {
    method: 'GET',
    path: '/products',
    operationId: 'listProducts',
    tags: ['products'],
    summary: 'List the catalog',
    security: PUBLIC_OPERATION,
    responses: { 200: { description: 'Every product', schema: ProductList }, ...serverProblemResponses({}) },
  },
  {
    method: 'GET',
    path: '/products/{id}',
    operationId: 'getProduct',
    tags: ['products'],
    summary: 'Get one product',
    security: PUBLIC_OPERATION,
    params: StrictIdParam,
    responses: {
      200: { description: 'The product', schema: ProductDto },
      ...serverProblemResponses(combineProblemCodes(PATH_PARAMETER_PROBLEMS, { 404: [PROBLEM_CODE.notFound] })),
    },
  },
];

const ORDER_OPERATIONS: readonly OperationSpec[] = [
  {
    method: 'POST',
    path: '/orders',
    operationId: 'createOrder',
    tags: ['orders'],
    summary: 'Place an order',
    description:
      'Prices are taken from the catalog at creation. The Idempotency-Key makes a retry safe: the same key and body answer 200 with the order created first.',
    headers: IdempotencyKeyHeader,
    body: CreateOrderRequest,
    responses: {
      201: { description: 'Order created', schema: OrderDto },
      200: { description: 'A retry with the same Idempotency-Key and body: the order created first', schema: OrderDto },
      ...serverProblemResponses(
        combineProblemCodes(JSON_BODY_PROBLEMS, {
          401: [PROBLEM_CODE.unauthorized],
          409: [PROBLEM_CODE.idempotencyConflict],
          422: [PROBLEM_CODE.unknownProducts],
        }),
        { 401: BEARER_CHALLENGE_HEADER },
      ),
    },
  },
  {
    method: 'GET',
    path: '/orders',
    operationId: 'listUserOrders',
    tags: ['orders'],
    summary: 'List my orders, newest first',
    query: StrictPageQuery,
    responses: {
      200: { description: 'One page of orders', schema: OrderPageDto },
      ...serverProblemResponses(
        { 400: [PROBLEM_CODE.validationFailed, PROBLEM_CODE.invalidCursor], 401: [PROBLEM_CODE.unauthorized] },
        { 401: BEARER_CHALLENGE_HEADER },
      ),
    },
  },
  {
    method: 'GET',
    path: '/orders/{id}',
    operationId: 'getOrder',
    tags: ['orders'],
    summary: 'Get one of my orders',
    description: "Another user's order answers 404, as a missing one does.",
    params: StrictIdParam,
    responses: {
      200: { description: 'The order', schema: OrderDto },
      ...serverProblemResponses(
        combineProblemCodes(PATH_PARAMETER_PROBLEMS, {
          401: [PROBLEM_CODE.unauthorized],
          404: [PROBLEM_CODE.notFound],
        }),
        { 401: BEARER_CHALLENGE_HEADER },
      ),
    },
  },
  {
    method: 'GET',
    path: '/orders/{id}/history',
    operationId: 'getOrderStatusHistory',
    tags: ['orders'],
    summary: 'Get the status history of one of my orders, oldest first',
    params: StrictIdParam,
    responses: {
      200: { description: 'Every status change', schema: OrderStatusHistoryDto },
      ...serverProblemResponses(
        combineProblemCodes(PATH_PARAMETER_PROBLEMS, {
          401: [PROBLEM_CODE.unauthorized],
          404: [PROBLEM_CODE.notFound],
        }),
        { 401: BEARER_CHALLENGE_HEADER },
      ),
    },
  },
];

const READINESS_OPERATION: OperationSpec = {
  method: 'GET',
  path: '/ready',
  operationId: 'getReadiness',
  tags: ['health'],
  summary: 'Readiness probe',
  description: 'Ready when the database answers; the cache is only reported. Not cached: every call checks.',
  security: PUBLIC_OPERATION,
  responses: {
    200: { description: 'Ready to serve', schema: ReadinessResponse },
    503: { description: 'Not ready: the database is down', schema: ReadinessResponse },
    ...problemResponses({ 500: [PROBLEM_CODE.internal] }),
  },
};

// Every operation but the readiness probe is rate limited (app.ts: rateLimitOf).
const LIMITED_OPERATIONS: readonly OperationSpec[] = [
  ...AUTH_OPERATIONS,
  ...CATALOG_OPERATIONS,
  ...ORDER_OPERATIONS,
].map(withRateLimit);

/** Every route of the public API but UNDOCUMENTED_ROUTES, described with the schemas its handlers parse with. */
export const PUBLIC_API_OPERATIONS: readonly OperationSpec[] = [READINESS_OPERATION, ...LIMITED_OPERATIONS].map(
  withRequestId,
);

const PUBLIC_API_INFO: ApiDocumentInfo = {
  title: 'Orders Lab public API',
  version: packageVersion(new URL('../../../package.json', import.meta.url)),
  description:
    'Accounts, the catalog and the orders of a signed-in user. Errors are RFC 9457 problem details (application/problem+json).',
  servers: [{ url: '/' }],
  tags: [
    { name: 'auth', description: 'Accounts and sessions' },
    { name: 'products', description: 'The catalog' },
    { name: 'orders', description: 'Orders of the signed-in user' },
    { name: 'health', description: 'Probes for the orchestrator' },
  ],
  securitySchemes: {
    bearerAuth: {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
      description: 'The accessToken of a TokenResponse.',
    },
  },
  security: [{ bearerAuth: [] }],
};

/** The OpenAPI 3.1 document of the public API. */
export function publicApiDocument(): OpenApiDocument {
  return buildOpenApiDocument(PUBLIC_API_INFO, PUBLIC_API_OPERATIONS);
}
