import { describe, expect, it } from 'vitest';
import type { OpenApiDocument, OpenApiOperation } from '../../../platform/http/types.ts';
import { openApiSchemaGaps } from './index.ts';
import { JSON_CONTENT_TYPE } from '../../../platform/http/openapi/build-document/index.ts';

const THING_REF = { $ref: '#/components/schemas/Thing' };
const DESCRIBED_ID = { type: 'string', description: 'Thing id' };

function documentWith(
  operation: Partial<OpenApiOperation>,
  schemas: OpenApiDocument['components']['schemas'] = { Thing: { type: 'object', description: 'A thing' } },
): OpenApiDocument {
  return {
    openapi: '3.1.1',
    info: { title: 'Gaps', version: '1.0.0' },
    paths: {
      '/things/{id}': { put: { operationId: 'putThing', tags: [], summary: 'Put', responses: {}, ...operation } },
    },
    components: { schemas },
  };
}

describe('openApiSchemaGaps', () => {
  it('finds nothing when every component, body, parameter and header is described', () => {
    const document = documentWith({
      parameters: [
        { name: 'id', in: 'path', required: true, schema: DESCRIBED_ID },
        { name: 'kind', in: 'query', required: false, schema: { $ref: '#/components/schemas/Thing' } },
      ],
      requestBody: { required: true, content: { [JSON_CONTENT_TYPE]: { schema: THING_REF } } },
      responses: {
        '200': {
          description: 'OK',
          headers: { 'x-request-id': { description: 'Echoed id', schema: { type: 'string' } } },
          content: { [JSON_CONTENT_TYPE]: { schema: { type: 'array', items: THING_REF } } },
        },
        '204': { description: 'No body' },
      },
    });

    expect(openApiSchemaGaps(document)).toEqual([]);
  });

  it('names every gap: undescribed component, parameter and header, and bodies that are no component', () => {
    const document = documentWith(
      {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', description: '  ' } }],
        requestBody: { required: true, content: { [JSON_CONTENT_TYPE]: { schema: { type: 'object' } } } },
        responses: {
          '200': {
            description: 'OK',
            headers: { 'retry-after': { schema: { type: 'string' } } },
            content: { [JSON_CONTENT_TYPE]: { schema: { type: 'array', items: { type: 'string' } } } },
          },
        },
      },
      { Thing: { type: 'object' } },
    );

    expect(openApiSchemaGaps(document)).toEqual([
      'components.schemas.Thing: no description',
      'PUT /things/{id} path parameter id: no description',
      `PUT /things/{id} requestBody ${JSON_CONTENT_TYPE}: schema is no component reference`,
      'PUT /things/{id} 200 header retry-after: no description',
      `PUT /things/{id} 200 ${JSON_CONTENT_TYPE}: schema is no component reference`,
    ]);
  });
});
