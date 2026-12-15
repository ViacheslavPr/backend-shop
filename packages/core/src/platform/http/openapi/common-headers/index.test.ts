import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS,
  REQUEST_ID_RESPONSE_HEADER,
  RETRY_AFTER_RESPONSE_HEADER,
  buildOpenApiDocument,
  withRequestId,
} from '../../../../http.ts';
import type { OperationSpec } from '../../../../http.ts';
import { MAX_REQUEST_ID_LENGTH, REQUEST_ID_HEADER } from '../../app/request-id/index.ts';

const KEY_FIELD = z.string().min(1).meta({ description: 'A key' });

function operation(overrides: Partial<OperationSpec>): OperationSpec {
  return {
    method: 'POST',
    path: '/things',
    operationId: 'createThing',
    tags: [],
    summary: 'Create',
    responses: { 201: { description: 'Created' }, 204: { description: 'Nothing' } },
    ...overrides,
  };
}

describe('withRequestId', () => {
  it.each([REQUEST_ID_HEADER, 'X-Request-Id'])(
    'refuses an operation that already declares the x-request-id header parameter (as %s)',
    (name) => {
      expect(() => withRequestId(operation({ headers: z.object({ [name]: KEY_FIELD }) }))).toThrow(
        new Error(`createThing already declares the ${REQUEST_ID_HEADER} header parameter`),
      );
    },
  );

  it('refuses an operation whose response already declares the x-request-id header', () => {
    expect(() =>
      withRequestId(operation({ responses: { 201: { description: 'Created', headers: REQUEST_ID_RESPONSE_HEADER } } })),
    ).toThrow(new Error(`createThing already declares the ${REQUEST_ID_HEADER} header of response 201`));
  });

  it('adds the optional x-request-id header parameter after the headers the operation already had, keeping their instances', () => {
    const headers = z.object({ 'idempotency-key': KEY_FIELD });

    const withId = withRequestId(operation({ headers }));

    expect(Object.keys(withId.headers?.shape ?? {})).toEqual(['idempotency-key', REQUEST_ID_HEADER]);
    expect(withId.headers?.shape['idempotency-key']).toBe(KEY_FIELD);
    const requestIdSchema = z.instanceof(z.ZodType).parse(withId.headers?.shape[REQUEST_ID_HEADER]);
    expect(requestIdSchema.safeParse(undefined).success).toBe(true);
  });

  it('adds x-request-id to the headers of every response, next to the headers a response already had', () => {
    const responses = {
      201: { description: 'Created', headers: RETRY_AFTER_RESPONSE_HEADER },
      204: { description: 'Nothing' },
    };

    const withId = withRequestId(operation({ responses }));

    expect(withId.responses).toStrictEqual({
      201: { description: 'Created', headers: { ...RETRY_AFTER_RESPONSE_HEADER, ...REQUEST_ID_RESPONSE_HEADER } },
      204: { description: 'Nothing', headers: REQUEST_ID_RESPONSE_HEADER },
    });
  });

  it('leaves every other field of the operation as it was', () => {
    const original = operation({ description: 'Keeps me', security: [] });

    const { headers: _headers, responses: _responses, ...rest } = withRequestId(original);

    expect(rest).toStrictEqual({
      method: 'POST',
      path: '/things',
      operationId: 'createThing',
      tags: [],
      summary: 'Create',
      description: 'Keeps me',
      security: [],
    });
  });

  it('documents the request header as an optional, described string parameter', () => {
    const document = buildOpenApiDocument({ title: 'Ids', version: '0.0.0' }, [withRequestId(operation({}))]);

    const parameters = document.paths['/things']?.post?.parameters ?? [];
    expect(
      parameters.map(({ name, in: location, required, schema }) => ({
        name,
        location,
        required,
        type: schema.type,
        isDescribed: typeof schema.description === 'string',
      })),
    ).toEqual([{ name: REQUEST_ID_HEADER, location: 'header', required: false, type: 'string', isDescribed: true }]);
  });
});

describe('REQUEST_ID_RESPONSE_HEADER', () => {
  const schema = Object.values(REQUEST_ID_RESPONSE_HEADER)[0]?.schema;

  it('is one required header named x-request-id', () => {
    expect(Object.entries(REQUEST_ID_RESPONSE_HEADER).map(([name, header]) => [name, header.required])).toEqual([
      [REQUEST_ID_HEADER, true],
    ]);
  });

  it.each([
    ['a generated UUID', randomUUID()],
    ['an echoed id of one character', 'a'],
    [`an echoed id of ${String(MAX_REQUEST_ID_LENGTH)} characters`, 'a'.repeat(MAX_REQUEST_ID_LENGTH)],
  ])('accepts %s', (_case, value) => {
    expect(schema?.safeParse(value).success).toBe(true);
  });

  it.each([
    ['an id one character too long', 'a'.repeat(MAX_REQUEST_ID_LENGTH + 1)],
    ['an empty id', ''],
    ['an id with a space', 'a b'],
  ])('refuses %s, which the server never sends', (_case, value) => {
    expect(schema?.safeParse(value).success).toBe(false);
  });
});

describe('RETRY_AFTER_RESPONSE_HEADER', () => {
  it('is one required Retry-After header whose value is the seconds the server sends', () => {
    const [name, header] = Object.entries(RETRY_AFTER_RESPONSE_HEADER)[0] ?? [];

    expect([
      name,
      header?.required,
      header?.schema.safeParse(String(DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS)).success,
      header?.schema.safeParse('2').success,
    ]).toEqual(['Retry-After', true, true, false]);
  });
});
