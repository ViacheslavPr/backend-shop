import type { FastifyBaseLogger, onRouteHookHandler } from 'fastify';
import type { ZodObject, ZodType } from 'zod';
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
}

export interface BaseConfig extends ProcessConfig {
  readonly port: number;
  readonly host: string;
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
  | { readonly type: 'apiKey'; readonly in: 'header' | 'query' | 'cookie'; readonly name: string; readonly description?: string };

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
