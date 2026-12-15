import { describe, expect, it } from 'vitest';
import { NOT_A_DOCUMENT, NOT_JSON, createDocumentValidator, pointerFragment } from './index.ts';
import { PROBLEM_CONTENT_TYPE } from '../../../platform/http/errors/problem/index.ts';

const DOCUMENT = {
  openapi: '3.1.1',
  info: { title: 'Probe', version: '1.0.0' },
  paths: {
    '/things/{id}': {
      get: {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', pattern: '^[1-9][0-9]*$' } }],
        responses: {
          '200': {
            description: 'A thing',
            content: { [PROBLEM_CONTENT_TYPE]: { schema: { $ref: '#/components/schemas/Thing' } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      Thing: {
        type: 'object',
        properties: { name: { type: 'string', minLength: 1 } },
        required: ['name'],
        additionalProperties: false,
      },
    },
  },
};

const THING = ['components', 'schemas', 'Thing'];
const ID_PARAMETER = ['paths', '/things/{id}', 'get', 'parameters', '0', 'schema'];
const PROBLEM_MEDIA_SCHEMA = [
  'paths',
  '/things/{id}',
  'get',
  'responses',
  '200',
  'content',
  PROBLEM_CONTENT_TYPE,
  'schema',
];

describe('pointerFragment', () => {
  it('escapes ~ and / per RFC 6901 and percent-encodes what a URI fragment cannot hold', () => {
    expect(pointerFragment(['paths', '/things/{id}', 'a~b', PROBLEM_CONTENT_TYPE])).toBe(
      '/paths/~1things~1%7Bid%7D/a~0b/application~1problem%2Bjson',
    );
  });

  it('is empty for the document root', () => {
    expect(pointerFragment([])).toBe('');
  });
});

describe('createDocumentValidator', () => {
  it.each([
    ['a component, last valid value', THING, { name: 'x' }, true],
    ['a component, empty name', THING, { name: '' }, false],
    ['a component, extra property', THING, { name: 'x', extra: 1 }, false],
    ['a path parameter schema, canonical id', ID_PARAMETER, '7', true],
    ['a path parameter schema, leading zero', ID_PARAMETER, '07', false],
    ['a media schema through its $ref', PROBLEM_MEDIA_SCHEMA, { name: 'x' }, true],
    ['a media schema through its $ref, missing name', PROBLEM_MEDIA_SCHEMA, {}, false],
  ])('checks %s', async (_case, pointer, value, expected) => {
    const validator = createDocumentValidator(DOCUMENT);
    try {
      expect(await validator.isValid(pointer, value)).toBe(expected);
    } finally {
      validator.close();
    }
  });

  it('keeps two documents apart, even with the same pointer', async () => {
    const strict = createDocumentValidator(DOCUMENT);
    const loose = createDocumentValidator({ ...DOCUMENT, components: { schemas: { Thing: { type: 'object' } } } });
    try {
      expect([await strict.isValid(THING, { extra: 1 }), await loose.isValid(THING, { extra: 1 })]).toEqual([
        false,
        true,
      ]);
    } finally {
      strict.close();
      loose.close();
    }
  });

  it('rejects a value that is not JSON instead of validating something else', async () => {
    const validator = createDocumentValidator(DOCUMENT);
    try {
      await expect(validator.isValid(THING, { name: 1n })).rejects.toThrow(new Error(NOT_JSON));
    } finally {
      validator.close();
    }
  });

  it('refuses a document that is not a JSON object', () => {
    expect(() => createDocumentValidator([DOCUMENT])).toThrow(new Error(NOT_A_DOCUMENT));
  });
});
