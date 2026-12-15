import { isDeepStrictEqual } from 'node:util';
import type { ComponentSchemas, JsonSchema, OpenApiParameter, OperationSpec, ParameterSource } from '../../types.ts';
import { isJsonObject } from '../json-object/index.ts';

const PATH_PARAMETER = /\{([^}]+)\}/g;
const NO_PROPERTIES: JsonSchema = {};
const PARAMETER_SOURCES: readonly ParameterSource[] = [
  { part: 'params', location: 'path' },
  { part: 'query', location: 'query' },
  { part: 'headers', location: 'header' },
];

function sortedNames(names: readonly string[]): readonly string[] {
  return [...names].toSorted();
}

function assertPathMatchesParams(operation: OperationSpec): void {
  const named = sortedNames([...operation.path.matchAll(PATH_PARAMETER)].map((match) => match[1] ?? ''));
  const declared = sortedNames(Object.keys(operation.params?.shape ?? {}));
  if (isDeepStrictEqual(named, declared)) {
    return;
  }
  throw new Error(
    `Operation "${operation.operationId}": path "${operation.path}" names parameters [${named.join(', ')}] but params has [${declared.join(', ')}]`,
  );
}

// A parameter object with `.meta({ id })` converts to a bare `$ref` with no properties, so its fields would vanish.
function assertEmitsDeclaredKeys(label: string, emitted: readonly string[], declared: readonly string[]): void {
  const emittedNames = sortedNames(emitted);
  const declaredNames = sortedNames(declared);
  if (isDeepStrictEqual(emittedNames, declaredNames)) {
    return;
  }
  throw new Error(
    `${label} schema emits [${emittedNames.join(', ')}] but declares [${declaredNames.join(', ')}]; a parameter object must not carry .meta({ id })`,
  );
}

function propertySchema(name: string, property: unknown): JsonSchema {
  if (!isJsonObject(property)) {
    throw new Error(`Parameter "${name}" has no JSON schema object`);
  }
  return property;
}

// Parameters are what the client sends, so they use the input JSON: a field with a default is optional on the wire.
function objectParameters(
  operation: OperationSpec,
  source: ParameterSource,
  components: ComponentSchemas,
): readonly OpenApiParameter[] {
  const schema = operation[source.part];
  if (schema === undefined) {
    return [];
  }
  const json = components.toJson(schema, 'input');
  const properties = isJsonObject(json.properties) ? json.properties : NO_PROPERTIES;
  assertEmitsDeclaredKeys(
    `Operation "${operation.operationId}": ${source.part}`,
    Object.keys(properties),
    Object.keys(schema.shape),
  );
  const required: readonly unknown[] = Array.isArray(json.required) ? json.required : [];
  return Object.entries(properties).map(([name, property]) => ({
    name,
    in: source.location,
    required: source.location === 'path' || required.includes(name),
    schema: propertySchema(name, property),
  }));
}

/** Path, query and header parameters in that order, each in the key order of its object schema. */
export function operationParameters(
  operation: OperationSpec,
  components: ComponentSchemas,
): readonly OpenApiParameter[] {
  assertPathMatchesParams(operation);
  return PARAMETER_SOURCES.flatMap((source) => objectParameters(operation, source, components));
}
