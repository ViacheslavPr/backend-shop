export { buildOpenApiDocument } from './platform/http/openapi/build-document/index.ts';
export {
  REQUEST_ID_RESPONSE_HEADER,
  RETRY_AFTER_RESPONSE_HEADER,
  withRequestId,
} from './platform/http/openapi/common-headers/index.ts';
export { packageVersion } from './platform/http/openapi/package-version/index.ts';
export {
  DOCS_UI_PATH,
  OPENAPI_JSON_PATH,
  docsRouteKeys,
  docsRoutes,
} from './platform/http/openapi/docs-routes/index.ts';
export { writeOpenApiDocument } from './platform/http/openapi/document-file/index.ts';
export { withRateLimit } from './platform/http/openapi/rate-limit-responses/index.ts';
export { createHttpApp } from './platform/http/app/create-http-app/index.ts';
export { RATE_LIMIT_WINDOW_MS } from './platform/http/app/rate-limit/index.ts';
export { HEALTH_PATH, LIVENESS_ROUTES } from './platform/http/app/health/index.ts';
export { ConfigError } from './platform/process/env/config-error/index.ts';
export {
  DEFAULT_SLOW_QUERY_MS,
  DEFAULT_SLOW_REDIS_MS,
  HTTP_SHUTDOWN_TIMEOUT_MS,
  baseEnvShape,
  boundedIntegerSchema,
  minBytesSecretSchema,
  processEnvShape,
  rateLimitMaxSchema,
} from './platform/process/env/env-schemas/index.ts';
export { parseEnv } from './platform/process/env/parse-env/index.ts';
export { toOrderDto } from './modules/orders/mappers/order/index.ts';
export { toPageDto } from './shared/pagination/page-dto/index.ts';
export { toProductDto } from './modules/catalog/mappers/product/index.ts';
export { toStatusHistoryEntryDto } from './modules/orders/mappers/status-history/index.ts';
export { DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS } from './platform/http/errors/classify-error/index.ts';
export { DB_FAILURE_STATEMENT_TIMEOUT } from './platform/http/errors/error-handler/index.ts';
export { PROBLEM_CODE } from './platform/http/errors/problem-code/index.ts';
export { UnauthorizedError } from './platform/http/errors/unauthorized-error/index.ts';
export {
  JSON_BODY_PROBLEMS,
  PATH_PARAMETER_PROBLEMS,
  combineProblemCodes,
  problemResponses,
  serverProblemResponses,
} from './platform/http/openapi/problem-responses/index.ts';
export { parseRequest } from './platform/http/request/parse-request/index.ts';
export {
  CANONICAL_POSITIVE_INTEGER,
  StrictIdParam,
  StrictPageQuery,
} from './platform/http/request/request-schemas/index.ts';
export { CREATED, NO_CONTENT, OK } from './platform/http/request/status/index.ts';
export { buildShutdownDeps } from './platform/process/lifecycle/shutdown-deps/index.ts';
export { createShutdownHandler } from './platform/process/lifecycle/shutdown/index.ts';
export {
  handleShutdownSignals,
  listenOrExit,
  loadConfigOrExit,
} from './platform/process/lifecycle/start-server/index.ts';
export type {
  ApiDocumentInfo,
  BaseConfig,
  DocsRoutesOptions,
  HttpMethod,
  OpenApiDocument,
  OperationSpec,
  ProblemCode,
  ProblemCodesByStatus,
  RateLimit,
  RateLimitOptions,
  ResponseHeaderSpec,
  ResponseSpec,
  SecurityRequirement,
  SecurityScheme,
} from './platform/http/types.ts';
export type { ProcessConfig, ShutdownApp, ShutdownClients, ShutdownDeps } from './platform/process/types.ts';
export type { PageDto } from './shared/pagination/types.ts';
