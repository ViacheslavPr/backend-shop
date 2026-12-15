import { describe, expect, it } from 'vitest';
import { openApiProblems } from './index.ts';

const VALID = {
  openapi: '3.1.1',
  info: { title: 'Probe', version: '1.0.0' },
  paths: {
    '/things/{id}': {
      get: {
        operationId: 'getThing',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'The thing' } },
      },
    },
  },
};

describe('openApiProblems', () => {
  it('returns no problems for a valid OpenAPI 3.1 document', async () => {
    expect(await openApiProblems(VALID)).toEqual([]);
  });

  it('reports the validator message for a path parameter that is not declared', async () => {
    const missingParameter = {
      ...VALID,
      paths: { '/things/{id}': { get: { ...VALID.paths['/things/{id}'].get, parameters: [] } } },
    };

    expect(await openApiProblems(missingParameter)).toEqual([
      '`/paths/things/{id}/get` is missing path parameter(s) for `{id}`.',
    ]);
  });

  it('does not mutate the document it validates', async () => {
    const document = structuredClone(VALID);

    await openApiProblems(document);

    expect(document).toStrictEqual(VALID);
  });

  it.each([[null], ['3.1.1'], [{ swagger: '2.0' }], [{ openapi: 3.1 }], [{ openapi: '2.0' }]])(
    'rejects %j as not an OpenAPI 3.x document',
    async (value) => {
      expect(await openApiProblems(value)).toEqual([
        'not an OpenAPI 3.x document: `openapi` is not a 3.x version string',
      ]);
    },
  );
});
