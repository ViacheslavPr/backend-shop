import fastify from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TOKEN_TYPE_BEARER } from '@orders/contracts';
import { StrictIdParam, StrictPageQuery, buildOpenApiDocument, problemResponses, withRequestId } from '../../../http.ts';
import type { OpenApiDocument, OperationSpec } from '../../../http.ts';
import { buildTestApp } from '../../http/test-app/index.ts';
import { JSON_CONTENT_TYPE } from '../../../platform/http/openapi/build-document/index.ts';
import { PROBLEM_CONTENT_TYPE } from '../../../platform/http/errors/problem/index.ts';
import { OPENAPI_VIOLATIONS_MESSAGE, attachOpenApiGuard, expectNoOpenApiViolations, takeOpenApiViolations } from './index.ts';

const Thing = z.object({ id: z.int(), name: z.string() }).meta({ id: 'Thing', description: 'A thing' });
const NewThing = z.object({ name: z.string().min(1) }).meta({ id: 'NewThing', description: 'A new thing' });
const SENT_THING = { id: 1, name: 'one' };
// Steers what GET /things sends; a header, because the guard flags query parameters the document does not name.
const LIE_HEADER = 'x-lie';
const CHALLENGE = { 'WWW-Authenticate': { description: 'challenge', required: true, schema: z.literal(TOKEN_TYPE_BEARER) } };

const BASE_OPERATIONS: readonly OperationSpec[] = [
  {
    method: 'GET',
    path: '/things',
    operationId: 'listThings',
    tags: [],
    summary: 'List',
    query: StrictPageQuery,
    responses: { 200: { description: 'Things', schema: z.array(Thing) }, ...problemResponses({ 400: ['VALIDATION_FAILED'] }) },
  },
  {
    method: 'GET',
    path: '/things/{id}',
    operationId: 'getThing',
    tags: [],
    summary: 'Get',
    params: StrictIdParam,
    responses: { 200: { description: 'A thing', schema: Thing }, ...problemResponses({ 401: ['UNAUTHORIZED'], 404: ['NOT_FOUND'] }, { 401: CHALLENGE }) },
  },
  { method: 'POST', path: '/things', operationId: 'createThing', tags: [], summary: 'Create', body: NewThing, responses: { 201: { description: 'Created', schema: Thing } } },
  {
    method: 'GET',
    path: '/search',
    operationId: 'searchThings',
    tags: [],
    summary: 'Search',
    query: z.object({ q: z.string().min(1).meta({ description: 'Search text' }) }),
    responses: { 200: { description: 'Things', schema: z.array(Thing) } },
  },
  { method: 'DELETE', path: '/things/{id}', operationId: 'deleteThing', tags: [], summary: 'Delete', params: StrictIdParam, responses: { 204: { description: 'Deleted' } } },
];
const OPERATIONS = BASE_OPERATIONS.map(withRequestId);

const DOCUMENT: OpenApiDocument = buildOpenApiDocument({ title: 'Guarded', version: '0.0.0' }, OPERATIONS);

const testApp = buildTestApp();
const { app } = testApp;

// What each route sends is steered by the request, so one app shows every kind of lie.
beforeAll(async () => {
  attachOpenApiGuard(app, { document: DOCUMENT, undocumentedRoutes: ['GET /health', 'HEAD /health'] });
  app.get('/things', async (request, reply) => {
    const lie = request.headers[LIE_HEADER];
    if (lie === 'extra-field') return [{ ...SENT_THING, secret: 'x' }];
    if (lie === 'status') return reply.code(418).send([]);
    if (lie === 'content-type') return reply.type('text/plain').send('[]');
    return [SENT_THING];
  });
  app.get('/things/:id', async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    if (id === '403') return reply.code(401).header('www-authenticate', 'Basic').type(PROBLEM_CONTENT_TYPE).send({ type: 'about:blank', title: 'Unauthorized', status: 401, code: 'UNAUTHORIZED', requestId: request.id });
    if (id === '405') return reply.type(JSON_CONTENT_TYPE).send('{not json');
    if (id === '402') return reply.code(401).type(PROBLEM_CONTENT_TYPE).send({ type: 'about:blank', title: 'Unauthorized', status: 401, code: 'UNAUTHORIZED', requestId: request.id });
    if (id === '401') return reply.code(401).header('www-authenticate', TOKEN_TYPE_BEARER).type(PROBLEM_CONTENT_TYPE).send({ type: 'about:blank', title: 'Unauthorized', status: 401, code: 'UNAUTHORIZED', requestId: request.id });
    if (id === '404') return reply.code(404).type(PROBLEM_CONTENT_TYPE).send({ type: 'about:blank', title: 'Not Found', status: 404, code: 'NOT_FOUND', requestId: request.id });
    if (id === '999') return reply.code(404).type(PROBLEM_CONTENT_TYPE).send({ type: 'about:blank', title: 'Not Found', status: 404, code: 'GONE', requestId: request.id });
    return { id: Number(id), name: 'got' };
  });
  app.post('/things', async (_request, reply) => reply.code(201).send(SENT_THING));
  app.delete('/things/:id', async (request, reply) => {
    const { id } = z.object({ id: z.string() }).parse(request.params);
    return id === '8' ? reply.code(204).send('{}') : reply.code(204).send();
  });
  app.get('/undocumented', async () => ({ ok: true }));
  // Ignores q, which the document requires: a 2xx without q proves the route takes input the document refuses.
  app.get('/search', async () => [SENT_THING]);
  await app.ready();
});

beforeEach(() => {
  takeOpenApiViolations();
});

afterAll(async () => {
  await testApp.close();
});

describe('attachOpenApiGuard: responses that match the document', () => {
  it.each([
    ['a documented 200 body', 'GET', '/things'],
    ['a documented problem with its code', 'GET', '/things/404'],
    ['a documented 401 with its required challenge header', 'GET', '/things/401'],
    ['a 204 without a body', 'DELETE', '/things/7'],
    ['HEAD, answered by the GET route', 'HEAD', '/things/7'],
    ['an excluded route', 'GET', '/health'],
    ['an unrouted 404 problem', 'GET', '/no/such/route'],
  ] as const)('records nothing for %s', async (_case, method, url) => {
    await app.inject({ method, url });

    expect(takeOpenApiViolations()).toEqual([]);
  });
});

describe('attachOpenApiGuard: responses the document does not describe', () => {
  it.each([
    ['a status the operation does not list', 'GET', '/things', { [LIE_HEADER]: 'status' }, ['GET /things -> 418: status 418 is not documented for GET /things']],
    ['a field the schema does not allow', 'GET', '/things', { [LIE_HEADER]: 'extra-field' }, ['GET /things -> 200: body does not match the document']],
    ['another content type', 'GET', '/things', { [LIE_HEADER]: 'content-type' }, [`GET /things -> 200: content-type text/plain is not documented (${JSON_CONTENT_TYPE})`]],
    ['a problem code the status does not list', 'GET', '/things/999', {}, ['GET /things/999 -> 404: code GONE is not documented for this status']],
    ['a required header left out', 'GET', '/things/402', {}, ['GET /things/402 -> 401: required header WWW-Authenticate is missing']],
    ['a documented header with another value', 'GET', '/things/403', {}, ['GET /things/403 -> 401: header WWW-Authenticate does not match the document']],
    ['a JSON content type over a body that is not JSON', 'GET', '/things/405', {}, ['GET /things/405 -> 200: body is not JSON']],
    ['a route the document does not have', 'GET', '/undocumented', {}, ['GET /undocumented -> 200: route GET /undocumented is not in the document']],
  ] as const)('records %s', async (_case, method, url, headers, expected) => {
    await app.inject({ method, url, headers });

    expect(takeOpenApiViolations()).toEqual(expected);
  });

  it('records a body on a response the document gives none', async () => {
    await app.inject({ method: 'DELETE', url: '/things/8' });

    expect(takeOpenApiViolations()).toEqual(['DELETE /things/8 -> 204: body where the document has none']);
  });

  it('never changes the response it checks', async () => {
    const response = await app.inject({ method: 'GET', url: '/things', headers: { [LIE_HEADER]: 'extra-field' } });

    expect([response.statusCode, response.json()]).toEqual([200, [{ ...SENT_THING, secret: 'x' }]]);
  });

  it('records an unrouted answer whose body is no ProblemDetails', async () => {
    // A bare Fastify app: createHttpApp already answers unrouted requests with a problem.
    const bare = fastify();
    attachOpenApiGuard(bare, { document: DOCUMENT, undocumentedRoutes: [] });
    bare.setNotFoundHandler(async (_request, reply) => reply.code(404).send({ missing: true }));
    try {
      await bare.inject({ method: 'GET', url: '/nowhere' });
    } finally {
      await bare.close();
    }

    expect(takeOpenApiViolations()).toEqual([
      `GET /nowhere -> 404: content-type ${JSON_CONTENT_TYPE} is not documented (${PROBLEM_CONTENT_TYPE})`,
      'GET /nowhere -> 404: body does not match the document',
    ]);
  });
});

describe('attachOpenApiGuard: a 2xx proves the request matched the document', () => {
  it.each([
    ['a path parameter the document refuses', 'GET', '/things/0x7', undefined, ['GET /things/0x7 -> 200: accepted path parameter id that the document refuses']],
    ['a query parameter the document refuses', 'GET', '/things?limit=0', undefined, ['GET /things?limit=0 -> 200: accepted query parameter limit that the document refuses']],
    ['a body the document refuses', 'POST', '/things', { name: '' }, ['POST /things -> 201: accepted a body that does not match the document']],
    ['a body on an operation without one', 'DELETE', '/things/7', { name: 'x' }, ['DELETE /things/7 -> 204: accepted a body the document does not describe']],
    ['no value for a required query parameter', 'GET', '/search', undefined, ['GET /search -> 200: accepted without required query parameter q']],
    ['a query parameter the document does not name', 'GET', '/search?q=a&debug=1', undefined, ['GET /search?q=a&debug=1 -> 200: accepted undocumented query parameter debug']],
  ] as const)('records %s', async (_case, method, url, payload, expected) => {
    await app.inject({ method, url, payload });

    expect(takeOpenApiViolations()).toEqual(expected);
  });

  it('records nothing for a documented request: parameters, x-request-id and body', async () => {
    await app.inject({ method: 'POST', url: '/things', payload: { name: 'n' }, headers: { 'x-request-id': 'req-1' } });
    await app.inject({ method: 'GET', url: '/things?limit=5&cursor=abc' });

    expect(takeOpenApiViolations()).toEqual([]);
  });

  it('does not judge the request of an error answer', async () => {
    await app.inject({ method: 'GET', url: '/things/404' });

    expect(takeOpenApiViolations()).toEqual([]);
  });
});

describe('attachOpenApiGuard: a guard that cannot check', () => {
  it('records the failure and leaves the response as the route sent it', async () => {
    // The 200 response points at a component the document does not have, so the validator cannot resolve it.
    const broken: OpenApiDocument = {
      ...DOCUMENT,
      paths: { '/broken': { get: { operationId: 'getBroken', tags: [], summary: 'Broken', responses: { '200': { description: 'OK', content: { [JSON_CONTENT_TYPE]: { schema: { $ref: '#/components/schemas/Missing' } } } } } } } },
    };
    const bare = fastify();
    attachOpenApiGuard(bare, { document: broken, undocumentedRoutes: [] });
    bare.get('/broken', async () => SENT_THING);
    try {
      const response = await bare.inject({ method: 'GET', url: '/broken' });

      expect([response.statusCode, response.json()]).toEqual([200, SENT_THING]);
    } finally {
      await bare.close();
    }

    expect(takeOpenApiViolations()).toEqual([expect.stringMatching(/^GET \/broken -> 200: guard failed: \S/)]);
  });
});

describe('expectNoOpenApiViolations: the shared after-test check', () => {
  it('passes when nothing was recorded', () => {
    expect(() => expectNoOpenApiViolations()).not.toThrow();
  });

  it('fails naming every recorded violation, then leaves the record empty', async () => {
    await app.inject({ method: 'GET', url: '/undocumented' });

    let failure: unknown;
    try {
      expectNoOpenApiViolations();
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain(OPENAPI_VIOLATIONS_MESSAGE);
    expect((failure as Error).message).toContain('GET /undocumented -> 200: route GET /undocumented is not in the document');
    expect(takeOpenApiViolations()).toEqual([]);
  });
});
