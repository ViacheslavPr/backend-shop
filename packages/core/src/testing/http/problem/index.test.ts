import { describe, expect, it } from 'vitest';
import { ProblemDetails } from '@orders/contracts';
import type { LightMyRequestResponse } from 'fastify';
import { UUID_V4, bodyOf, expectProblem } from './index.ts';
import { buildTestApp } from '../test-app/index.ts';

describe('UUID_V4', () => {
  it('matches a version-4 UUID and nothing else', () => {
    expect(UUID_V4.test('0b8f3c0e-6a43-4f6e-9a77-3f3c1d2f9a11')).toBe(true);
    expect(UUID_V4.test('0b8f3c0e-6a43-1f6e-9a77-3f3c1d2f9a11')).toBe(false);
    expect(UUID_V4.test('0b8f3c0e-6a43-4f6e-7a77-3f3c1d2f9a11')).toBe(false);
    expect(UUID_V4.test('not-a-uuid')).toBe(false);
    expect(UUID_V4.test('0B8F3C0E-6A43-4F6E-9A77-3F3C1D2F9A11')).toBe(false);
  });
});

describe('expectProblem and bodyOf', () => {
  async function respond(url: string): Promise<LightMyRequestResponse> {
    const testApp = buildTestApp();
    try {
      return await testApp.app.inject({ method: 'GET', url });
    } finally {
      await testApp.close();
    }
  }

  it('bodyOf returns the parsed JSON body', async () => {
    const response = await respond('/health');

    expect(bodyOf(response)).toEqual({ status: 'ok' });
  });

  it('expectProblem returns the parsed problem for a matching status and code', async () => {
    const response = await respond('/nope');

    const problem = expectProblem(response, 404, 'ROUTE_NOT_FOUND');

    expect(problem).toEqual(ProblemDetails.parse(response.json()));
    expect(problem.requestId).toBe(response.headers['x-request-id']);
  });

  it('expectProblem fails on a wrong status', async () => {
    const response = await respond('/nope');

    expect(() => expectProblem(response, 400, 'ROUTE_NOT_FOUND')).toThrow(/404/);
  });

  it('expectProblem fails on a wrong code', async () => {
    const response = await respond('/nope');

    expect(() => expectProblem(response, 404, 'OTHER_CODE')).toThrow(/ROUTE_NOT_FOUND/);
  });

  it('expectProblem fails on a non-problem response', async () => {
    const response = await respond('/health');

    expect(() => expectProblem(response, 200, 'X')).toThrow(/problem\\\+json/);
  });
});
