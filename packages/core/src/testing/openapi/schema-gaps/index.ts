import type {
  JsonSchema,
  OpenApiDocument,
  OpenApiMediaType,
  OpenApiOperation,
  OpenApiParameter,
  OpenApiResponse,
} from '../../../platform/http/types.ts';
import { COMPONENT_PREFIX } from '../../../platform/http/openapi/component-schemas/index.ts';

function isComponentRef(schema: unknown): boolean {
  return (
    typeof schema === 'object' &&
    schema !== null &&
    '$ref' in schema &&
    typeof schema.$ref === 'string' &&
    schema.$ref.startsWith(COMPONENT_PREFIX)
  );
}

// A list of components (`ProductDto[]`) needs no name of its own: its items carry the id and the description.
function isNamedSchema(schema: JsonSchema): boolean {
  return isComponentRef(schema) || (schema.type === 'array' && isComponentRef(schema.items));
}

function hasDescription(schema: JsonSchema): boolean {
  return typeof schema.description === 'string' && schema.description.trim() !== '';
}

function componentGaps(document: OpenApiDocument): readonly string[] {
  return Object.entries(document.components.schemas)
    .filter(([, schema]) => !hasDescription(schema))
    .map(([id]) => `components.schemas.${id}: no description`);
}

function parameterGaps(label: string, parameters: readonly OpenApiParameter[]): readonly string[] {
  return parameters
    .filter((parameter) => !hasDescription(parameter.schema) && !isComponentRef(parameter.schema))
    .map((parameter) => `${label} ${parameter.in} parameter ${parameter.name}: no description`);
}

function contentGaps(label: string, content: Readonly<Record<string, OpenApiMediaType>>): readonly string[] {
  return Object.entries(content)
    .filter(([, media]) => !isNamedSchema(media.schema))
    .map(([mediaType]) => `${label} ${mediaType}: schema is no component reference`);
}

function responseGaps(label: string, response: OpenApiResponse): readonly string[] {
  const headerGaps = Object.entries(response.headers ?? {})
    .filter(([, header]) => (header.description ?? '').trim() === '')
    .map(([name]) => `${label} header ${name}: no description`);
  return [...headerGaps, ...contentGaps(label, response.content ?? {})];
}

function operationGaps(label: string, operation: OpenApiOperation): readonly string[] {
  return [
    ...parameterGaps(label, operation.parameters ?? []),
    ...contentGaps(`${label} requestBody`, operation.requestBody?.content ?? {}),
    ...Object.entries(operation.responses).flatMap(([status, response]) =>
      responseGaps(`${label} ${status}`, response),
    ),
  ];
}

/**
 * What keeps a document from being self-explaining: a component without a description, a body that is no named
 * component, a parameter or response header without a description. `[]` means none.
 */
export function openApiSchemaGaps(document: OpenApiDocument): readonly string[] {
  const operations = Object.entries(document.paths).flatMap(([path, item]) =>
    Object.entries(item).flatMap(([method, operation]) =>
      operation === undefined ? [] : [{ label: `${method.toUpperCase()} ${path}`, operation }],
    ),
  );
  return [...componentGaps(document), ...operations.flatMap(({ label, operation }) => operationGaps(label, operation))];
}
