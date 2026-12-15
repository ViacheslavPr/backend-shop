import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { OpenApiDocument } from '../../../platform/http/types.ts';
import { serializeOpenApiDocument } from '../../../platform/http/openapi/document-file/index.ts';

/** Why the committed file is not `document`, telling what to run; undefined when it is. */
export function documentFileDrift(fileUrl: URL, document: OpenApiDocument): string | undefined {
  const committed = existsSync(fileUrl) ? readFileSync(fileUrl, 'utf8') : undefined;
  return committed === serializeOpenApiDocument(document)
    ? undefined
    : `${fileURLToPath(fileUrl)} is not the generated document: run \`pnpm openapi:update\` and commit the file`;
}
