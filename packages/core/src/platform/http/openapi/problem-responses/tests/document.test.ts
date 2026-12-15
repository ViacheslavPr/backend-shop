import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument, problemResponses } from '../../../../../http.ts';
import type { ApiDocumentInfo, OperationSpec } from '../../../../../http.ts';
import { PROBLEM_DETAILS_JSON, PROBLEM_DETAILS_REF, openApiProblems } from '../../../../../testing/openapi/index.ts';
import { EXAMPLE_REQUEST_ID } from '../index.ts';
import { PROBLEM_CONTENT_TYPE } from '../../../errors/problem/index.ts';

const INFO: ApiDocumentInfo = { title: 'Problems', version: '0.0.1' };

describe('problemResponses inside buildOpenApiDocument', () => {
  function listWithProblems(): OperationSpec {
    return {
      method: 'GET',
      path: '/things',
      operationId: 'listThings',
      tags: ['things'],
      summary: 'List things',
      responses: {
        200: { description: 'The things' },
        ...problemResponses({ 400: ['INVALID_CURSOR'], 500: ['INTERNAL'] }),
      },
    };
  }

  it('renders each problem status as application/problem+json with the ProblemDetails schema and code examples', () => {
    const document = buildOpenApiDocument(INFO, [listWithProblems()]);

    expect(document.paths['/things']).toStrictEqual({
      get: {
        operationId: 'listThings',
        tags: ['things'],
        summary: 'List things',
        responses: {
          '200': { description: 'The things' },
          '400': {
            description: 'Bad Request: INVALID_CURSOR',
            content: {
              [PROBLEM_CONTENT_TYPE]: {
                schema: PROBLEM_DETAILS_REF,
                examples: {
                  INVALID_CURSOR: {
                    value: {
                      type: 'about:blank',
                      title: 'Bad Request',
                      status: 400,
                      code: 'INVALID_CURSOR',
                      requestId: EXAMPLE_REQUEST_ID,
                    },
                  },
                },
              },
            },
          },
          '500': {
            description: 'Internal Server Error: INTERNAL',
            content: {
              [PROBLEM_CONTENT_TYPE]: {
                schema: PROBLEM_DETAILS_REF,
                examples: {
                  INTERNAL: {
                    value: {
                      type: 'about:blank',
                      title: 'Internal Server Error',
                      status: 500,
                      code: 'INTERNAL',
                      requestId: EXAMPLE_REQUEST_ID,
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
  });

  it('stores ProblemDetails once, as a component', () => {
    const document = buildOpenApiDocument(INFO, [listWithProblems()]);

    expect(document.components.schemas).toStrictEqual({ ProblemDetails: PROBLEM_DETAILS_JSON });
  });

  it('passes @readme/openapi-parser validation', async () => {
    expect(await openApiProblems(buildOpenApiDocument(INFO, [listWithProblems()]))).toEqual([]);
  });
});
