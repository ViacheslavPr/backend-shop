import { afterAll, describe, expect, it } from 'vitest';
import { takeOpenApiViolations } from '@orders/core/testing';
import { buildTestApp } from '../build-test-app/index.ts';

const testApp = buildTestApp();

afterAll(async () => {
  await testApp.close();
});

describe('buildTestApp attaches the OpenAPI guard', () => {
  it('records a route the document does not have, so every route test is checked against the document', async () => {
    testApp.app.get('/__undocumented', async () => ({ ok: true }));
    await testApp.app.ready();

    await testApp.app.inject({ method: 'GET', url: '/__undocumented' });

    expect(takeOpenApiViolations()).toEqual([
      'GET /__undocumented -> 200: route GET /__undocumented is not in the document',
    ]);
  });
});
