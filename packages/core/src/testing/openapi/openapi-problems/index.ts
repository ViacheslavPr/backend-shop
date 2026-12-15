import { validate } from '@readme/openapi-parser';
import type { OpenAPIDocument } from '@readme/openapi-parser';

const NOT_OPENAPI = 'not an OpenAPI 3.x document: `openapi` is not a 3.x version string';

function isOpenApi3(value: unknown): value is OpenAPIDocument {
  return (
    typeof value === 'object' &&
    value !== null &&
    'openapi' in value &&
    typeof value.openapi === 'string' &&
    value.openapi.startsWith('3.')
  );
}

/**
 * Validates a document with @readme/openapi-parser and returns its error messages; `[]` means valid.
 * The document goes through a JSON round trip first: the validator dereferences in place, and what
 * is served is the JSON text, not the object.
 */
export async function openApiProblems(document: unknown): Promise<readonly string[]> {
  const copy: unknown = JSON.parse(JSON.stringify(document));
  if (!isOpenApi3(copy)) {
    return [NOT_OPENAPI];
  }
  const result = await validate(copy);
  return result.valid ? [] : result.errors.map((error) => error.message);
}
