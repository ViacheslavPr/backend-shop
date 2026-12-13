import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../../../platform/http/openapi/build-document/index.ts';
import { writeOpenApiDocument } from '../../../platform/http/openapi/document-file/index.ts';
import { documentFileDrift } from './index.ts';

const DOCUMENT = buildOpenApiDocument({ title: 'File test', version: '1.0.0' }, []);
// A space in the path: the message names the file as a path, not as a %20-escaped URL.
const directory = mkdtempSync(join(tmpdir(), 'openapi drift '));
const file = pathToFileURL(join(directory, 'openapi.json'));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('documentFileDrift', () => {
  it('documentFileDrift is undefined for an up-to-date file', () => {
    writeOpenApiDocument(file, DOCUMENT);

    expect(documentFileDrift(file, DOCUMENT)).toBeUndefined();
  });

  it('documentFileDrift tells to run the update script when the file differs or is missing', () => {
    const changed = buildOpenApiDocument({ title: 'File test', version: '2.0.0' }, []);
    const missing = pathToFileURL(join(directory, 'missing.json'));

    expect([documentFileDrift(file, changed), documentFileDrift(missing, DOCUMENT)]).toEqual([
      `${fileURLToPath(file)} is not the generated document: run \`pnpm openapi:update\` and commit the file`,
      `${fileURLToPath(missing)} is not the generated document: run \`pnpm openapi:update\` and commit the file`,
    ]);
  });
});
