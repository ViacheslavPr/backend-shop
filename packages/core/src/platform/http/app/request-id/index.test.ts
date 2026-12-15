import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UUID_V4 } from '../../../../testing/http/index.ts';
import { buildTestApp } from '../../../../testing/http/test-app/index.ts';
import { REQUEST_ID_LOG_KEY } from '../../../logger/log-context/index.ts';
import { MAX_REQUEST_ID_LENGTH } from './index.ts';

const testApp = buildTestApp();
const { app, rawLines, logLines } = testApp;

async function getHealth(
  headers?: Record<string, string>,
): Promise<{ status: number; body: unknown; requestId: unknown }> {
  const response = await app.inject({ method: 'GET', url: '/health', ...(headers ? { headers } : {}) });
  return { status: response.statusCode, body: response.json(), requestId: response.headers['x-request-id'] };
}

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await testApp.close();
});

describe('MAX_REQUEST_ID_LENGTH', () => {
  it('is 128: the literal is pinned here once, the cases below take it from the code', () => {
    expect(MAX_REQUEST_ID_LENGTH).toBe(128);
  });
});

describe('requestId generation', () => {
  it('generates a UUID v4 when no x-request-id header is sent', async () => {
    const result = await getHealth();

    expect(result.requestId).toMatch(UUID_V4);
  });

  it('generates a different id for every request', async () => {
    const first = await getHealth();
    const second = await getHealth();

    expect(first.requestId).toMatch(UUID_V4);
    expect(second.requestId).toMatch(UUID_V4);
    expect(first.requestId).not.toBe(second.requestId);
  });
});

describe('requestId taken from the incoming header', () => {
  it.each([
    ['plain token', 'abc-123'],
    ['all allowed punctuation', 'a.b_c-D.9'],
    ['UUID', '0b8f3c0e-6a43-4f6e-9a77-3f3c1d2f9a11'],
    ['1 character (shortest valid)', 'x'],
    ['128 characters (longest valid)', 'a'.repeat(MAX_REQUEST_ID_LENGTH)],
  ])('keeps a valid incoming id: %s', async (_name, incoming) => {
    const result = await getHealth({ 'x-request-id': incoming });

    expect(result.status).toBe(200);
    expect(result.requestId).toBe(incoming);
  });
});

describe('invalid incoming requestId is replaced', () => {
  it.each([
    ['contains a space', 'abc def'],
    ['contains a newline', 'abc\ndef'],
    ['129 characters (first too long)', 'a'.repeat(MAX_REQUEST_ID_LENGTH + 1)],
    ['empty string', ''],
    ['contains a slash', 'abc/def'],
    ['contains a non-ASCII letter', 'abcé'],
  ])('replaces an id that %s with a UUID v4', async (_name, incoming) => {
    const result = await getHealth({ 'x-request-id': incoming });

    expect(result.status).toBe(200);
    expect(result.requestId).toMatch(UUID_V4);
    expect(result.requestId).not.toBe(incoming);
  });
});

describe('requestId in logs', () => {
  it('writes the response requestId as requestId in the log lines of that request', async () => {
    rawLines.length = 0;
    const incoming = 'log-check-1';

    const result = await getHealth({ 'x-request-id': incoming });
    const requestLines = logLines().filter((line) => line[REQUEST_ID_LOG_KEY] !== undefined);

    expect(result.requestId).toBe(incoming);
    expect(requestLines.length).toBeGreaterThan(0);
    expect(requestLines.map((line) => line[REQUEST_ID_LOG_KEY])).toEqual(requestLines.map(() => incoming));
    expect(requestLines.every((line) => line['service'] === 'http-kit-test')).toBe(true);
  });

  it('logs the generated id when the incoming one was invalid, never the invalid value', async () => {
    rawLines.length = 0;
    const invalid = 'bad id/with space';

    const result = await getHealth({ 'x-request-id': invalid });
    const requestIds = logLines()
      .map((line) => line[REQUEST_ID_LOG_KEY])
      .filter((requestId) => requestId !== undefined);

    expect(result.requestId).toMatch(UUID_V4);
    expect(requestIds.length).toBeGreaterThan(0);
    expect(requestIds).toEqual(requestIds.map(() => result.requestId));
  });

  it('never writes the invalid incoming id anywhere in the raw log text', async () => {
    rawLines.length = 0;
    const invalid = 'evil id/with space';

    await getHealth({ 'x-request-id': invalid });
    const rawText = rawLines.join('');

    expect(rawText.length).toBeGreaterThan(0);
    expect(rawText).not.toContain(invalid);
    expect(rawText).not.toContain('evil');
  });

  it('keeps the log lines of two requests apart by requestId', async () => {
    rawLines.length = 0;

    const first = await getHealth({ 'x-request-id': 'first-req' });
    const second = await getHealth({ 'x-request-id': 'second-req' });
    const requestIds = new Set(
      logLines()
        .map((line) => line[REQUEST_ID_LOG_KEY])
        .filter((requestId) => requestId !== undefined),
    );

    expect(first.requestId).toBe('first-req');
    expect(second.requestId).toBe('second-req');
    expect(requestIds).toEqual(new Set(['first-req', 'second-req']));
  });
});
