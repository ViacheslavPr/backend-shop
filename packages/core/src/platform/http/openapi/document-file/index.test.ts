import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from '../build-document/index.ts';
import { serializeOpenApiDocument, writeOpenApiDocument } from './index.ts';

const DOCUMENT = buildOpenApiDocument({ title: 'File test', version: '1.0.0' }, []);
const directory = mkdtempSync(join(tmpdir(), 'openapi-file-'));
const file = pathToFileURL(join(directory, 'openapi.json'));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('the committed OpenAPI document file', () => {
  it('is the document as two-space JSON with a final newline, so diffs stay line by line', () => {
    expect(serializeOpenApiDocument(DOCUMENT)).toBe(`${JSON.stringify(DOCUMENT, null, 2)}\n`);
  });

  it('writeOpenApiDocument writes exactly that text', () => {
    writeOpenApiDocument(file, DOCUMENT);

    expect(readFileSync(file, 'utf8')).toBe(serializeOpenApiDocument(DOCUMENT));
  });
});
