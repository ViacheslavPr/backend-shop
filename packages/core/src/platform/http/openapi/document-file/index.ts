import { writeFileSync } from 'node:fs';
import type { OpenApiDocument } from '../../types.ts';

const JSON_INDENT = 2;

/** The document as committed in `apps/<api>/openapi.json`: two-space JSON and a final newline. */
export function serializeOpenApiDocument(document: OpenApiDocument): string {
  return `${JSON.stringify(document, null, JSON_INDENT)}\n`;
}

/** Writes the committed file (`pnpm openapi:update`). */
export function writeOpenApiDocument(fileUrl: URL, document: OpenApiDocument): void {
  writeFileSync(fileUrl, serializeOpenApiDocument(document));
}
