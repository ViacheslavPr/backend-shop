import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JSON_BODY_PROBLEMS, PATH_PARAMETER_PROBLEMS } from '../../../../../http.ts';
import { buildTestApp } from '../../../../../testing/http/test-app/index.ts';
import { expectProblem } from '../../../../../testing/http/problem/index.ts';
import { BODY_LIMIT_BYTES } from '../../../../../testing/http/body-limit/index.ts';
import { JSON_CONTENT_TYPE } from '../../build-document/index.ts';

// Fastify's frameworkErrors answer before routing (no onSend hook sees them), so the documented codes are pinned here
// against a real app instead of by the OpenAPI guard.
const testApp = buildTestApp();
const { app } = testApp;
// Fastify's default maxParamLength.
const MAX_PARAM_LENGTH = 100;

beforeAll(async () => {
  app.get('/things/:id', async () => ({ ok: true }));
  app.post('/things', async () => ({ ok: true }));
  await app.ready();
});

afterAll(async () => {
  await testApp.close();
});

describe('PATH_PARAMETER_PROBLEMS against a real app', () => {
  it('lists the code of an undecodable URL under 400', async () => {
    const problem = expectProblem(await app.inject({ method: 'GET', url: '/things/%E0%A4%A' }), 400, 'BAD_REQUEST');

    expect(PATH_PARAMETER_PROBLEMS[400]).toContain(problem.code);
  });

  it('lists the code of a parameter one character over maxParamLength under 414, and passes the longest allowed', async () => {
    const tooLong = expectProblem(
      await app.inject({ method: 'GET', url: `/things/${'1'.repeat(MAX_PARAM_LENGTH + 1)}` }),
      414,
      'URI_TOO_LONG',
    );
    const longest = await app.inject({ method: 'GET', url: `/things/${'1'.repeat(MAX_PARAM_LENGTH)}` });

    expect([PATH_PARAMETER_PROBLEMS[414], tooLong.code, longest.statusCode]).toEqual([
      [tooLong.code],
      'URI_TOO_LONG',
      200,
    ]);
  });
});

describe('JSON_BODY_PROBLEMS against a real app', () => {
  it.each([
    ['malformed JSON', 400, 'BAD_REQUEST', { 'content-type': JSON_CONTENT_TYPE }, '{'],
    [
      'a body over the limit',
      413,
      'PAYLOAD_TOO_LARGE',
      { 'content-type': JSON_CONTENT_TYPE },
      `"${'x'.repeat(BODY_LIMIT_BYTES)}"`,
    ],
    ['a body that is not JSON', 415, 'UNSUPPORTED_MEDIA_TYPE', { 'content-type': 'application/xml' }, '<x/>'],
  ] as const)('lists the code of %s under its status', async (_case, status, code, headers, payload) => {
    const problem = expectProblem(await app.inject({ method: 'POST', url: '/things', headers, payload }), status, code);

    expect(JSON_BODY_PROBLEMS[status]).toContain(problem.code);
  });
});
