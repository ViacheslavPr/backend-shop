import { randomUUID } from 'node:crypto';
import { registerSchema, unregisterSchema, validate } from '@hyperjump/json-schema/openapi-3-1';
import type { Validator } from '@hyperjump/json-schema/openapi-3-1';
import type { DocumentValidator, JsonValue } from '../../types.ts';

const OPENAPI_31_DIALECT = 'https://spec.openapis.org/oas/3.1/dialect/base';
const DOCUMENT_BASE_URI = 'https://orders.test/openapi/';
export const NOT_JSON = 'value is not JSON (a function, undefined, bigint or a non-finite number inside)';
export const NOT_A_DOCUMENT = 'An OpenAPI document must be a JSON object';

function isJsonRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isJsonValue(value: unknown): value is JsonValue {
  if (Array.isArray(value)) {
    return value.every(isJsonValue);
  }
  if (isJsonRecord(value)) {
    return Object.values(value).every(isJsonValue);
  }
  return value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value));
}

function toJsonValue(value: unknown): JsonValue {
  if (!isJsonValue(value)) {
    throw new Error(NOT_JSON);
  }
  return value;
}

function toJsonObject(value: unknown): { [key: string]: JsonValue } {
  const json = toJsonValue(value);
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new Error(NOT_A_DOCUMENT);
  }
  return json;
}

/** The URI fragment of a JSON pointer: each segment escaped (RFC 6901), then percent-encoded (RFC 3986). */
export function pointerFragment(segments: readonly string[]): string {
  return segments.map((segment) => `/${encodeURIComponent(segment.replaceAll('~', '~0').replaceAll('/', '~1'))}`).join('');
}

/**
 * Registers the document with @hyperjump/json-schema in the OpenAPI 3.1 dialect, so a value is checked against the
 * JSON schema the client reads, not against the Zod schema it came from. Each validator gets its own URI; `close`
 * unregisters it.
 */
export function createDocumentValidator(document: unknown): DocumentValidator {
  const uri = `${DOCUMENT_BASE_URI}${randomUUID()}.json`;
  registerSchema(toJsonObject(document), uri, OPENAPI_31_DIALECT);
  const compiled = new Map<string, Promise<Validator>>();
  function validatorFor(schemaPointer: readonly string[]): Promise<Validator> {
    const url = `${uri}#${pointerFragment(schemaPointer)}`;
    const known = compiled.get(url) ?? validate(url);
    compiled.set(url, known);
    return known;
  }
  return {
    isValid: async (schemaPointer, value) => (await validatorFor(schemaPointer))(toJsonValue(value)).valid,
    close: () => {
      unregisterSchema(uri);
    },
  };
}
