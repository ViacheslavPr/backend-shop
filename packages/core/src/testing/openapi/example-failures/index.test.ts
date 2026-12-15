import { describe, expect, it } from 'vitest';
import { openApiExampleFailures } from './index.ts';
import { PROBLEM_CONTENT_TYPE } from '../../../platform/http/errors/problem/index.ts';

const THING = {
  type: 'object',
  properties: { name: { type: 'string', minLength: 1 } },
  required: ['name'],
  additionalProperties: false,
};

function documentWith(thing: object, mediaExamples: object, parameterExamples: readonly unknown[]): object {
  return {
    openapi: '3.1.1',
    info: { title: 'Examples', version: '1.0.0' },
    paths: {
      '/things/{id}': {
        get: {
          parameters: [
            {
              name: 'id',
              in: 'path',
              required: true,
              schema: { type: 'string', pattern: '^[1-9][0-9]*$', examples: parameterExamples },
            },
          ],
          responses: {
            '404': {
              description: 'Not found',
              content: {
                [PROBLEM_CONTENT_TYPE]: { schema: { $ref: '#/components/schemas/Thing' }, examples: mediaExamples },
              },
            },
          },
        },
      },
    },
    components: { schemas: { Thing: thing } },
  };
}

describe('openApiExampleFailures', () => {
  it('passes schema examples, media-type examples and parameter examples that fit their schema', async () => {
    const document = documentWith({ ...THING, examples: [{ name: 'a' }] }, { MISSING: { value: { name: 'b' } } }, [
      '1',
    ]);

    expect(await openApiExampleFailures(document)).toEqual([]);
  });

  it('names the location of each example that does not fit, of every kind', async () => {
    const document = documentWith(
      { ...THING, examples: [{ name: 'a' }, { name: '' }] },
      { MISSING: { value: { name: 'b', extra: true } } },
      ['01'],
    );

    expect(await openApiExampleFailures(document)).toEqual([
      '/paths//things/{id}/get/parameters/0/schema/examples/0',
      `/paths//things/{id}/get/responses/404/content/${PROBLEM_CONTENT_TYPE}/examples/MISSING`,
      '/components/schemas/Thing/examples/1',
    ]);
  });

  it('reads a property named examples as a schema, not as the keyword', async () => {
    const withProperty = {
      type: 'object',
      properties: { examples: { type: 'string', examples: [1] } },
      examples: [{ examples: 'x' }],
    };

    expect(await openApiExampleFailures(documentWith(withProperty, {}, []))).toEqual([
      '/components/schemas/Thing/properties/examples/examples/0',
    ]);
  });

  it('checks the examples maps of parameters and response headers against their schema', async () => {
    const document = {
      openapi: '3.1.1',
      info: { title: 'Maps', version: '1.0.0' },
      paths: {
        '/things': {
          get: {
            parameters: [
              {
                name: 'limit',
                in: 'query',
                schema: { type: 'integer' },
                examples: { GOOD: { value: 5 }, BAD: { value: 'nope' } },
              },
            ],
            responses: {
              '200': {
                description: 'OK',
                headers: { 'retry-after': { schema: { type: 'string' }, examples: { BAD: { value: 1 } } } },
              },
            },
          },
        },
      },
    };

    expect(await openApiExampleFailures(document)).toEqual([
      '/paths//things/get/parameters/0/examples/BAD',
      '/paths//things/get/responses/200/headers/retry-after/examples/BAD',
    ]);
  });

  it('checks a component named examples as a schema, its bad example included', async () => {
    const document = {
      ...documentWith(THING, {}, []),
      components: { schemas: { examples: { type: 'string', examples: ['ok', 2] } } },
    };

    expect(await openApiExampleFailures(document)).toEqual(['/components/schemas/examples/examples/1']);
  });

  it('reports an Example Object without an inline value at its location instead of throwing', async () => {
    const document = documentWith(THING, { EXTERNAL: { externalValue: 'https://example.test/thing.json' } }, []);

    expect(await openApiExampleFailures(document)).toEqual([
      `/paths//things/{id}/get/responses/404/content/${PROBLEM_CONTENT_TYPE}/examples/EXTERNAL`,
    ]);
  });
});
