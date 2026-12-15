import type { FastifyBaseLogger, FastifyReply, FastifyRequest, onRouteHookHandler } from 'fastify';
import type { ZodObject, ZodType } from 'zod';
import type { RedisClient } from '../cache/types.ts';
import type { ProcessConfig } from '../process/types.ts';
import type { PROBLEM_CODE } from './errors/problem-code/index.ts';

/** Probes behind GET /ready; each answers whether its dependency is reachable and never throws. */
export interface ReadinessChecks {
  readonly database: () => Promise<boolean>;
  readonly cache: () => Promise<boolean>;
}

export interface HttpAppOptions {
  readonly logger: FastifyBaseLogger;
  readonly readiness: ReadinessChecks;
  /** Called for every route the app registers, from the first one on (route-coverage tests). */
  readonly onRoute?: onRouteHookHandler;
  /** How long a client may take to send a whole request; HTTP_REQUEST_TIMEOUT_MS by default (tests pass a small one). */
  readonly requestTimeoutMs?: number;
  /**
   * Per-client-IP limits counted in Redis; without it nothing is limited (the core tests' apps). The limit runs before
   * the onRequest hooks of route scopes; put auth hooks there, not on the root.
   */
  readonly rateLimit?: RateLimitOptions;
  /**
   * Fastify's trustProxy: the proxies (addresses, CIDR networks, proxy-addr range names) whose X-Forwarded-For names
   * the client IP. Empty or absent trusts none.
   */
  readonly trustProxy?: readonly string[];
}

export interface BaseConfig extends ProcessConfig {
  readonly port: number;
  readonly host: string;
  /** TRUST_PROXY: the proxies whose X-Forwarded-For names the client IP (the rate-limit key); empty trusts none. */
  readonly trustProxy: readonly string[];
}

/** What the client is told about a failure, before request-specific fields are added. */
export interface ProblemSpec {
  readonly status: number;
  readonly code: string;
  readonly detail?: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly headers?: Readonly<Record<string, string>>;
}

export type Classifier = (error: unknown) => ProblemSpec | undefined;

export type FastifyStatusError = Error & { readonly code: string; readonly statusCode: number };

/** A problem already serialized, so sending it cannot fail on serialization. */
export interface SerializedProblem {
  readonly status: number;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface RequestValidationIssue {
  readonly path: readonly PropertyKey[];
  readonly message: string;
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** Scheme name → required scopes; `[]` for schemes without scopes. */
export type SecurityRequirement = Readonly<Record<string, readonly string[]>>;

export interface ResponseHeaderSpec {
  readonly description?: string;
  /** True when every response of this status carries the header. */
  readonly required?: boolean;
  readonly schema: ZodType;
}

/** A code a problem+json response can carry (PROBLEM_CODE). */
export type ProblemCode = (typeof PROBLEM_CODE)[keyof typeof PROBLEM_CODE];

/** Status -> the error codes a problem of that status may carry. */
export type ProblemCodesByStatus = Readonly<Record<number, readonly ProblemCode[]>>;

/** Status -> the headers every problem of that status carries. */
export type ProblemHeadersByStatus = Readonly<Record<number, Readonly<Record<string, ResponseHeaderSpec>>>>;

export interface ResponseExample {
  readonly value: unknown;
}

export interface ResponseSpec {
  readonly description: string;
  /** Defaults to `application/json`; ignored without a schema. */
  readonly contentType?: string;
  /** No schema means no body, as for a 204. */
  readonly schema?: ZodType;
  readonly headers?: Readonly<Record<string, ResponseHeaderSpec>>;
  readonly examples?: Readonly<Record<string, ResponseExample>>;
}

export interface OperationSpec {
  readonly method: HttpMethod;
  readonly path: string;
  readonly operationId: string;
  readonly tags: readonly string[];
  readonly summary: string;
  readonly description?: string;
  /** `[]` marks a public operation; absent inherits the document security. */
  readonly security?: readonly SecurityRequirement[];
  readonly params?: ZodObject;
  readonly query?: ZodObject;
  readonly headers?: ZodObject;
  readonly body?: ZodType;
  readonly responses: Readonly<Record<number, ResponseSpec>>;
}

export type SecurityScheme =
  | { readonly type: 'http'; readonly scheme: string; readonly bearerFormat?: string; readonly description?: string }
  | {
      readonly type: 'apiKey';
      readonly in: 'header' | 'query' | 'cookie';
      readonly name: string;
      readonly description?: string;
    };

export interface ApiServer {
  readonly url: string;
  readonly description?: string;
}

export interface ApiTag {
  readonly name: string;
  readonly description?: string;
}

export interface ApiDocumentInfo {
  readonly title: string;
  readonly version: string;
  readonly description?: string;
  readonly servers?: readonly ApiServer[];
  readonly tags?: readonly ApiTag[];
  readonly securitySchemes?: Readonly<Record<string, SecurityScheme>>;
  readonly security?: readonly SecurityRequirement[];
}

export type JsonSchema = Readonly<Record<string, unknown>>;

export type SchemaIo = 'input' | 'output';

/** Converts Zod schemas to JSON, collecting every schema with a meta id as a shared component. */
export interface ComponentSchemas {
  readonly toJson: (schema: ZodType, io: SchemaIo) => JsonSchema;
  readonly all: () => Readonly<Record<string, JsonSchema>>;
}

export type ParameterLocation = 'path' | 'query' | 'header';

/** Which `OperationSpec` field holds the parameter object, and where its fields go on the wire. */
export interface ParameterSource {
  readonly part: 'params' | 'query' | 'headers';
  readonly location: ParameterLocation;
}

export interface OpenApiParameter {
  readonly name: string;
  readonly in: ParameterLocation;
  readonly required: boolean;
  readonly schema: JsonSchema;
}

export interface OpenApiMediaType {
  readonly schema: JsonSchema;
  readonly examples?: Readonly<Record<string, ResponseExample>>;
}

export interface OpenApiHeader {
  readonly description?: string;
  readonly required?: boolean;
  readonly schema: JsonSchema;
}

export interface OpenApiResponse {
  readonly description: string;
  readonly headers?: Readonly<Record<string, OpenApiHeader>>;
  readonly content?: Readonly<Record<string, OpenApiMediaType>>;
}

export interface OpenApiOperation {
  readonly operationId: string;
  readonly tags: readonly string[];
  readonly summary: string;
  readonly description?: string;
  readonly security?: readonly SecurityRequirement[];
  readonly parameters?: readonly OpenApiParameter[];
  readonly requestBody?: { readonly required: true; readonly content: Readonly<Record<string, OpenApiMediaType>> };
  readonly responses: Readonly<Record<string, OpenApiResponse>>;
}

export type OpenApiMethodKey = Lowercase<HttpMethod>;

export type OpenApiPathItem = Readonly<Partial<Record<OpenApiMethodKey, OpenApiOperation>>>;

export interface OpenApiDocument {
  readonly openapi: '3.1.1';
  readonly info: Pick<ApiDocumentInfo, 'title' | 'version' | 'description'>;
  readonly servers?: readonly ApiServer[];
  readonly tags?: readonly ApiTag[];
  readonly paths: Readonly<Record<string, OpenApiPathItem>>;
  readonly components: {
    readonly schemas: Readonly<Record<string, JsonSchema>>;
    readonly securitySchemes?: Readonly<Record<string, SecurityScheme>>;
  };
  readonly security?: readonly SecurityRequirement[];
}

export interface DocsRoutesOptions {
  readonly document: OpenApiDocument;
  /** Swagger UI on /docs besides the JSON (public API); the private API serves the JSON only. */
  readonly ui: boolean;
}

/** What one request costs a client: `max` requests per `windowMs` from one IP. */
export interface RateLimit {
  readonly max: number;
  readonly windowMs: number;
}

/** Routes (`METHOD /url`) that share one counter per client, apart from every other route's. */
export interface RateLimitBucket {
  readonly name: string;
  readonly limit: RateLimit;
  readonly routes: readonly string[];
}

export interface RateLimitOptions {
  /** Where the counters live, so every replica of the app sees the same count. */
  readonly redis: RedisClient;
  /** The limit of every routed request that no bucket names and no exempt path covers. */
  readonly global: RateLimit;
  readonly buckets?: readonly RateLimitBucket[];
  /** Paths never limited, with everything under them (`/docs` covers `/docs/static/x`); /health and /ready always are. */
  readonly exemptPaths?: readonly string[];
}

/** A rate-limit counter as the store reports it: requests counted in the window and milliseconds the window has left. */
export interface RateLimitCounter {
  readonly current: number;
  readonly ttl: number;
}

/** One count to make: the bucket-and-client key, and the window a new counter lives for. */
export interface RateLimitCount {
  readonly key: string;
  readonly windowMs: number;
}

export type RateLimitStoreCallback = (error: Error | null, counter?: RateLimitCounter) => void;

/** The store API @fastify/rate-limit calls (its FastifyRateLimitStore, without the optional read and decr). */
export interface RateLimitStore {
  incr(key: string, callback: RateLimitStoreCallback, timeWindow: number, max: number): void;
  child(): RateLimitStore;
}

export type RateLimitStoreClass = new () => RateLimitStore;

export interface RateLimitStoreOptions {
  readonly redis: RedisClient;
  /** Told of every failed count; the request is then served without a limit. */
  readonly onError: (error: Error) => void;
}

/** Counts one request in its bucket; rejects with RateLimitedError once the client is over the limit. */
export type RateLimitLimiter = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
