import { existsSync, readFileSync, writeFileSync } from 'node:fs';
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

/** Why the committed file is not `document`, telling what to run; undefined when it is. */
export function documentFileDrift(fileUrl: URL, document: OpenApiDocument): string | undefined {
  const committed = existsSync(fileUrl) ? readFileSync(fileUrl, 'utf8') : undefined;
  return committed === serializeOpenApiDocument(document) ? undefined : `${fileUrl.pathname} is not the generated document: run \`pnpm openapi:update\` and commit the file`;
}
