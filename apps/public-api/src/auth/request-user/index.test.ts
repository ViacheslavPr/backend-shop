import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import type { FastifyRequest } from 'fastify';
import { INT4_MAX } from '@orders/contracts';
import { authenticatedUser, rememberUser } from './index.ts';

const app = Fastify();
const captured: FastifyRequest[] = [];

app.get('/', async (request) => {
  captured.push(request);
  return {};
});

async function captureRequest(): Promise<FastifyRequest> {
  await app.inject({ method: 'GET', url: '/' });
  const request = captured.at(-1);
  if (request === undefined) throw new Error('route did not run');
  return request;
}

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe('request-user', () => {
  it('returns the id remembered for that request, and only for that request', async () => {
    const first = await captureRequest();
    const second = await captureRequest();

    rememberUser(first, 7);
    rememberUser(second, INT4_MAX);

    expect([authenticatedUser(first), authenticatedUser(second)]).toEqual([7, INT4_MAX]);
  });

  it('throws for a request that was never remembered', async () => {
    const request = await captureRequest();

    expect(() => authenticatedUser(request)).toThrow(
      new Error('authenticatedUser called on a request the auth hook did not pass'),
    );
  });
});
