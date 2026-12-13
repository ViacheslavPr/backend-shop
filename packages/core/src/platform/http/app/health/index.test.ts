import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp } from '../../../../testing/http/test-app/index.ts';
import { HEALTH_PATH, LIVENESS_ROUTES } from './index.ts';
import type { StatusAndBody } from '../../../../testing/types.ts';

const testApp = buildTestApp();
const { app } = testApp;

async function getHealth(): Promise<StatusAndBody> {
  const response = await app.inject({ method: 'GET', url: '/health' });
  return { status: response.statusCode, body: response.json() };
}

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await testApp.close();
});

describe('GET /health', () => {
  it('answers 200 { status: "ok" }', async () => {
    const result = await getHealth();

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ status: 'ok' });
  });
});

describe('LIVENESS_ROUTES', () => {
  it('names GET /health and the HEAD Fastify adds beside it, the routes every OpenAPI document leaves out', () => {
    expect([HEALTH_PATH, LIVENESS_ROUTES]).toEqual(['/health', ['GET /health', 'HEAD /health']]);
  });
});
