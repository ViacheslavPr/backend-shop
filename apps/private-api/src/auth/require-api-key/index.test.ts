import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_KEY_HEADER, ProblemDetails, TOKEN_TYPE_BEARER } from '@orders/contracts';
import { createHttpApp } from '@orders/core/http';
import {
  JSON_CONTENT_TYPE,
  LEVEL_INFO,
  createLogSink,
  expectProblem,
  expectUnauthorizedProblem,
} from '@orders/core/testing';
import { REQUEST_ID_LOG_KEY, createLogger } from '@orders/core';
import { EXPECTED_API_KEY_CHALLENGE } from '../../testing/api-key/index.ts';
import { attachDocumentGuard } from '../../testing/openapi-guard/index.ts';
import { digestApiKey } from '../api-key/index.ts';
import { requireApiKey } from './index.ts';

const KEY = 'require-api-key-test-key-0123456789';

const sink = createLogSink();
const logger = createLogger({ service: 'private-api-test', level: 'info', destination: sink.destination });

// The same shape buildApp uses: one encapsulated plugin with the hook; /health, /ready and 404 stay outside it.
const guarded: FastifyPluginAsync = async (scope) => {
  scope.addHook('onRequest', requireApiKey(digestApiKey(KEY)));
  scope.get('/__test/guarded', async () => ({ secret: 'ok' }));
  scope.post('/__test/guarded', async () => ({ created: true }));
};

const app: FastifyInstance = createHttpApp({
  logger,
  readiness: { database: async () => true, cache: async () => true },
});
void app.register(guarded);
// /__test/guarded exists only in this test; /ready and the 404 answers are still checked against the private API document.
attachDocumentGuard(app, ['GET /__test/guarded', 'POST /__test/guarded']);

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  sink.rawLines.length = 0;
});

describe('requireApiKey accepts', () => {
  it('the exact key', async () => {
    const response = await app.inject({ method: 'GET', url: '/__test/guarded', headers: { [API_KEY_HEADER]: KEY } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ secret: 'ok' });
    expect(response.headers['www-authenticate']).toBeUndefined();
  });

  it('the header name in any case (X-API-KEY)', async () => {
    const response = await app.inject({ method: 'GET', url: '/__test/guarded', headers: { 'X-API-KEY': KEY } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ secret: 'ok' });
  });
});

describe('requireApiKey rejects with the exact 401', () => {
  const lastChanged = `${KEY.slice(0, -1)}X`;

  it.each<[string, Record<string, string | string[]>]>([
    ['no header', {}],
    ['an empty header', { [API_KEY_HEADER]: '' }],
    ['a wrong key of the same length', { [API_KEY_HEADER]: lastChanged }],
    ['a shorter key', { [API_KEY_HEADER]: KEY.slice(0, -1) }],
    ['a longer key', { [API_KEY_HEADER]: `${KEY}x` }],
    ['the key in upper case when it has lower-case letters', { [API_KEY_HEADER]: KEY.toUpperCase() }],
    ['the header repeated (node joins it into "key, key")', { [API_KEY_HEADER]: [KEY, KEY] }],
    ['the key in the Authorization header instead', { authorization: `${TOKEN_TYPE_BEARER} ${KEY}` }],
  ])('%s', async (_name, headers) => {
    const response = await app.inject({
      method: 'GET',
      url: '/__test/guarded',
      headers: { ...headers, 'x-request-id': 'req-401' },
    });

    expectUnauthorizedProblem(response, { url: '/__test/guarded', challenge: EXPECTED_API_KEY_CHALLENGE });
    expect(response.headers['x-request-id']).toBe('req-401');
    expect(ProblemDetails.safeParse(response.json()).success).toBe(true);
  });

  it('answers 401 before the body is validated or the route runs', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/guarded',
      headers: { 'content-type': JSON_CONTENT_TYPE },
      payload: '{not json',
    });

    expectProblem(response, 401, 'UNAUTHORIZED');
    expect(response.headers['www-authenticate']).toBe(EXPECTED_API_KEY_CHALLENGE);
  });
});

describe('requireApiKey with a body', () => {
  it('lets a valid key through to content-type handling: text/plain gets 415', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/__test/guarded',
      headers: { [API_KEY_HEADER]: KEY, 'content-type': 'text/plain' },
      payload: 'x',
    });

    expectProblem(response, 415, 'UNSUPPORTED_MEDIA_TYPE');
    expect(response.headers['www-authenticate']).toBeUndefined();
  });
});

describe('routes outside the guarded plugin', () => {
  it('serves /health without a key and without a challenge', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
    expect(response.headers['www-authenticate']).toBeUndefined();
  });

  it('serves /ready without a key and without a challenge', async () => {
    const response = await app.inject({ method: 'GET', url: '/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ready', checks: { database: 'up', cache: 'up' } });
    expect(response.headers['www-authenticate']).toBeUndefined();
  });

  it('answers an unknown route without a key with ROUTE_NOT_FOUND, not 401, and without a challenge', async () => {
    const response = await app.inject({ method: 'GET', url: '/nope' });

    expectProblem(response, 404, 'ROUTE_NOT_FOUND');
    expect(response.headers['www-authenticate']).toBeUndefined();
  });
});

describe('logging', () => {
  it('never writes the key into the log after a 200 and a 401', async () => {
    await app.inject({ method: 'GET', url: '/__test/guarded', headers: { [API_KEY_HEADER]: KEY } });
    await app.inject({ method: 'GET', url: '/__test/guarded', headers: { [API_KEY_HEADER]: `${KEY}-wrong` } });

    const text = sink.rawLines.join('');
    expect(text).not.toBe('');
    expect(text).not.toContain(KEY);
  });

  it('logs the 401 at info level with the request id', async () => {
    await app.inject({ method: 'GET', url: '/__test/guarded', headers: { 'x-request-id': 'req-log-401' } });

    const refused = sink.logLines().filter((line) => line['code'] === 'UNAUTHORIZED');
    expect(refused).toEqual([
      expect.objectContaining({
        level: LEVEL_INFO,
        status: 401,
        code: 'UNAUTHORIZED',
        [REQUEST_ID_LOG_KEY]: 'req-log-401',
      }),
    ]);
  });

  it('redacts an x-api-key request header passed to the logger (seam with the core logger)', () => {
    logger.info({ req: { headers: { [API_KEY_HEADER]: KEY } } }, 'probe');

    const probe = sink.logLines().filter((line) => line['msg'] === 'probe');
    expect(probe).toEqual([expect.objectContaining({ req: { headers: { [API_KEY_HEADER]: '[Redacted]' } } })]);
    expect(sink.rawLines.join('')).not.toContain(KEY);
  });
});
