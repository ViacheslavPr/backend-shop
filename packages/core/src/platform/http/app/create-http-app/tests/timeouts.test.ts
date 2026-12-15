import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../../../../logger/create-logger/index.ts';
import {
  DATABASE_STATEMENT_TIMEOUT_MS,
  DATABASE_TRANSACTION_TIMEOUT_MS,
} from '../../../../db/create-prisma-client/index.ts';
import { HTTP_SHUTDOWN_TIMEOUT_MS } from '../../../../process/env/env-schemas/index.ts';
import { createLogSink } from '../../../../../testing/http/index.ts';
import { ANY_PORT, LOOPBACK } from '../../../../../testing/http/free-port/index.ts';
import { timed } from '../../../../../testing/timed/index.ts';
import { TEST_HTTP_REQUEST_TIMEOUT_MS, TEST_WAIT_MS, TIMEOUT_SLACK_MS } from '../../../../../testing/timeouts/index.ts';
import { withTimeout } from '../../../../../testing/with-timeout/index.ts';
import { HTTP_REQUEST_TIMEOUT_MS, REQUEST_TIMEOUT_CHECKS, createHttpApp } from '../index.ts';
import type { FastifyInstance } from 'fastify';

const ECHO_URL = '/__test/echo';
const READY_CHECKS = { database: async () => true, cache: async () => true };
/** A body announced as 100 bytes of which only one arrives: the client stalls mid-request. */
const STALLED_BODY_REQUEST = `POST ${ECHO_URL} HTTP/1.1\r\nHost: ${LOOPBACK}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`;
const GET_HEALTH = `GET /health HTTP/1.1\r\nHost: ${LOOPBACK}\r\n\r\n`;
const REQUEST_TIMEOUT_STATUS_LINE = 'HTTP/1.1 408 Request Timeout';
const OK_STATUS_LINE = 'HTTP/1.1 200 OK';
/** How late Node may notice an expired request: one connection check after the timeout, plus timer lag. */
const LATEST_TIMEOUT_MS =
  TEST_HTTP_REQUEST_TIMEOUT_MS + TEST_HTTP_REQUEST_TIMEOUT_MS / REQUEST_TIMEOUT_CHECKS + TIMEOUT_SLACK_MS;

const apps: FastifyInstance[] = [];
const sockets: Socket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const app of apps.splice(0)) await app.close();
});

/** A listening app with the test request timeout; `handled` counts the requests that reached the echo handler. */
async function listeningApp(): Promise<{ port: number; handled: () => number }> {
  let handledCount = 0;
  const logger = createLogger({
    service: 'http-timeout-test',
    level: 'info',
    destination: createLogSink().destination,
  });
  const app = createHttpApp({ logger, readiness: READY_CHECKS, requestTimeoutMs: TEST_HTTP_REQUEST_TIMEOUT_MS });
  apps.push(app);
  app.post(ECHO_URL, (request) => {
    handledCount += 1;
    return { body: request.body };
  });
  await app.listen({ port: ANY_PORT, host: LOOPBACK });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('no port assigned');
  return { port: address.port, handled: () => handledCount };
}

/** Opens a raw connection; resolves once it is connected. */
async function openSocket(port: number): Promise<Socket> {
  const socket = connect(port, LOOPBACK);
  sockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  return socket;
}

/** Everything the server sent until it closed the connection. */
async function untilClosed(socket: Socket): Promise<string> {
  let received = '';
  socket.on('data', (chunk: Buffer) => {
    received += chunk.toString('latin1');
  });
  await new Promise<void>((resolve) => socket.once('close', () => resolve()));
  return received;
}

/** The next chunk the server sends. */
async function nextChunk(socket: Socket): Promise<string> {
  return new Promise<string>((resolve) => socket.once('data', (chunk: Buffer) => resolve(chunk.toString('latin1'))));
}

function statusLineOf(response: string): string | undefined {
  return response.split('\r\n')[0];
}

describe('createHttpApp request timeout', () => {
  it('waits longer than a statement and a whole transaction, and stops before the graceful shutdown is forced', () => {
    // Assert: a request still running its database work must not be cut off by the HTTP timeout first.
    expect(HTTP_REQUEST_TIMEOUT_MS).toBe(30_000);
    expect(DATABASE_STATEMENT_TIMEOUT_MS).toBeLessThan(DATABASE_TRANSACTION_TIMEOUT_MS);
    expect(DATABASE_TRANSACTION_TIMEOUT_MS).toBeLessThan(HTTP_REQUEST_TIMEOUT_MS);
    expect(HTTP_SHUTDOWN_TIMEOUT_MS).toBeLessThan(HTTP_REQUEST_TIMEOUT_MS);
  });

  it('applies HTTP_REQUEST_TIMEOUT_MS when no timeout is given, in the Node server it created', () => {
    // Arrange
    const logger = createLogger({
      service: 'http-timeout-test',
      level: 'info',
      destination: createLogSink().destination,
    });

    // Act
    const app = createHttpApp({ logger, readiness: READY_CHECKS });
    apps.push(app);

    // Assert: Node derives headersTimeout from the requestTimeout its constructor got (min(60 s, requestTimeout)).
    expect([app.server.requestTimeout, app.server.headersTimeout]).toEqual([
      HTTP_REQUEST_TIMEOUT_MS,
      HTTP_REQUEST_TIMEOUT_MS,
    ]);
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses requestTimeoutMs %s (0 would turn the timeout off) with the exact message',
    (requestTimeoutMs) => {
      // Arrange
      const logger = createLogger({
        service: 'http-timeout-test',
        level: 'info',
        destination: createLogSink().destination,
      });

      // Act + Assert
      expect(() => createHttpApp({ logger, readiness: READY_CHECKS, requestTimeoutMs })).toThrow(
        new Error(`requestTimeoutMs must be a positive integer, got ${String(requestTimeoutMs)}`),
      );
    },
  );

  it('accepts requestTimeoutMs 1, the smallest valid value', () => {
    // Arrange
    const logger = createLogger({
      service: 'http-timeout-test',
      level: 'info',
      destination: createLogSink().destination,
    });

    // Act
    const app = createHttpApp({ logger, readiness: READY_CHECKS, requestTimeoutMs: 1 });
    apps.push(app);

    // Assert
    expect(app.server.requestTimeout).toBe(1);
  });

  it('answers 408 and closes a connection whose body stalls, within the request timeout; the handler never runs', async () => {
    // Arrange
    const { port, handled } = await listeningApp();

    // Act: timed from before the connection opens, since Node counts the request time from the connection's start.
    const { result: response, elapsedMs } = await timed(async () => {
      const socket = await openSocket(port);
      const closed = untilClosed(socket);
      socket.write(STALLED_BODY_REQUEST);
      return withTimeout(closed, TEST_WAIT_MS, 'the server to close a connection with a stalled body');
    });

    // Assert
    expect(statusLineOf(response)).toBe(REQUEST_TIMEOUT_STATUS_LINE);
    expect(elapsedMs).toBeGreaterThanOrEqual(TEST_HTTP_REQUEST_TIMEOUT_MS);
    expect(elapsedMs).toBeLessThan(LATEST_TIMEOUT_MS);
    expect(handled()).toBe(0);
  });

  it('keeps an idle keep-alive connection open past the request timeout: the next request on it gets 200', async () => {
    // Arrange
    const { port } = await listeningApp();
    const socket = await openSocket(port);
    socket.write(GET_HEALTH);
    const first = await withTimeout(nextChunk(socket), TEST_WAIT_MS, 'the first response');

    // Act: stay idle past the request timeout and one more connection check.
    await new Promise((resolve) => setTimeout(resolve, LATEST_TIMEOUT_MS));
    socket.write(GET_HEALTH);
    const second = await withTimeout(nextChunk(socket), TEST_WAIT_MS, 'the second response on the same connection');

    // Assert
    expect([statusLineOf(first), statusLineOf(second)]).toEqual([OK_STATUS_LINE, OK_STATUS_LINE]);
  });
});
