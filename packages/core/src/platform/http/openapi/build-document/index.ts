import type { ZodType } from 'zod';
import type {
  ApiDocumentInfo,
  ComponentSchemas,
  HttpMethod,
  OpenApiDocument,
  OpenApiHeader,
  OpenApiMediaType,
  OpenApiMethodKey,
  OpenApiOperation,
  OpenApiPathItem,
  OpenApiResponse,
  OperationSpec,
  ResponseHeaderSpec,
  ResponseSpec,
} from '../../types.ts';
import { createComponentSchemas } from '../component-schemas/index.ts';
import { operationParameters } from '../operation-parameters/index.ts';

const OPENAPI_VERSION = '3.1.1';
export const JSON_CONTENT_TYPE = 'application/json';
const METHOD_KEYS = {
  GET: 'get',
  POST: 'post',
  PUT: 'put',
  PATCH: 'patch',
  DELETE: 'delete',
} as const satisfies Record<HttpMethod, OpenApiMethodKey>;

function assertUniqueOperationIds(operations: readonly OperationSpec[]): void {
  const ids = operations.map((operation) => operation.operationId);
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
  if (duplicate === undefined) {
    return;
  }
  throw new Error(`Duplicate operationId "${duplicate}"`);
}

function toHeader(header: ResponseHeaderSpec, components: ComponentSchemas): OpenApiHeader {
  return {
    ...(header.description === undefined ? {} : { description: header.description }),
    ...(header.required === undefined ? {} : { required: header.required }),
    schema: components.toJson(header.schema, 'output'),
  };
}

function toMediaType(
  schema: ZodType,
  examples: ResponseSpec['examples'],
  components: ComponentSchemas,
): OpenApiMediaType {
  return { schema: components.toJson(schema, 'output'), ...(examples === undefined ? {} : { examples }) };
}

function toResponse(response: ResponseSpec, components: ComponentSchemas): OpenApiResponse {
  const { headers, schema } = response;
  return {
    description: response.description,
    ...(headers === undefined
      ? {}
      : {
          headers: Object.fromEntries(
            Object.entries(headers).map(([name, header]) => [name, toHeader(header, components)]),
          ),
        }),
    ...(schema === undefined
      ? {}
      : {
          content: { [response.contentType ?? JSON_CONTENT_TYPE]: toMediaType(schema, response.examples, components) },
        }),
  };
}

// Request bodies and parameters are what the client sends (io 'input'); responses are what the server sends (io 'output').
function toOperation(operation: OperationSpec, components: ComponentSchemas): OpenApiOperation {
  const { description, security, body } = operation;
  const parameters = operationParameters(operation, components);
  return {
    operationId: operation.operationId,
    tags: operation.tags,
    summary: operation.summary,
    ...(description === undefined ? {} : { description }),
    ...(security === undefined ? {} : { security }),
    ...(parameters.length === 0 ? {} : { parameters }),
    ...(body === undefined
      ? {}
      : {
          requestBody: {
            required: true,
            content: { [JSON_CONTENT_TYPE]: { schema: components.toJson(body, 'input') } },
          },
        }),
    responses: Object.fromEntries(
      Object.entries(operation.responses).map(([status, response]) => [status, toResponse(response, components)]),
    ),
  };
}

function addOperation(
  paths: Readonly<Record<string, OpenApiPathItem>>,
  operation: OperationSpec,
  components: ComponentSchemas,
): Readonly<Record<string, OpenApiPathItem>> {
  const methodKey = METHOD_KEYS[operation.method];
  const pathItem = paths[operation.path];
  const existing = pathItem?.[methodKey];
  if (existing !== undefined) {
    throw new Error(
      `Duplicate operation ${operation.method} ${operation.path} ("${existing.operationId}", "${operation.operationId}")`,
    );
  }
  return { ...paths, [operation.path]: { ...pathItem, [methodKey]: toOperation(operation, components) } };
}

function toPaths(
  operations: readonly OperationSpec[],
  components: ComponentSchemas,
): Readonly<Record<string, OpenApiPathItem>> {
  return operations.reduce<Readonly<Record<string, OpenApiPathItem>>>(
    (paths, operation) => addOperation(paths, operation, components),
    {},
  );
}

/** An OpenAPI 3.1 document built from the same Zod schemas the routes parse with; it describes, it never validates. */
export function buildOpenApiDocument(info: ApiDocumentInfo, operations: readonly OperationSpec[]): OpenApiDocument {
  const { description, servers, tags, securitySchemes, security } = info;
  assertUniqueOperationIds(operations);
  const components = createComponentSchemas();
  const paths = toPaths(operations, components);
  return {
    openapi: OPENAPI_VERSION,
    info: { title: info.title, version: info.version, ...(description === undefined ? {} : { description }) },
    ...(servers === undefined ? {} : { servers }),
    ...(tags === undefined ? {} : { tags }),
    paths,
    components: { schemas: components.all(), ...(securitySchemes === undefined ? {} : { securitySchemes }) },
    ...(security === undefined ? {} : { security }),
  };
}
