import { connect } from 'node:net';
import { describe, expect, it } from 'vitest';
import { TEST_POLL_MS } from '../../timeouts/index.ts';
import { LOOPBACK } from '../free-port/index.ts';
import { startSilentServer } from './index.ts';

describe('startSilentServer', () => {
  it('accepts a connection and sends nothing, then close() ends that connection', async () => {
    // Arrange
    const server = await startSilentServer();
    const client = connect(server.port, LOOPBACK);
    const received: Buffer[] = [];
    client.on('data', (chunk: Buffer) => received.push(chunk));
    const closed = new Promise<void>((resolve) => client.once('close', () => resolve()));
    client.on('error', () => undefined);
    await new Promise<void>((resolve) => client.once('connect', () => resolve()));
    client.write('PING\r\n');

    // Act: give a server that would answer time to do so
    await new Promise<void>((resolve) => setTimeout(resolve, TEST_POLL_MS));
    const acceptedBeforeClose = server.acceptedConnections();
    await server.close();
    await closed;

    // Assert
    expect(acceptedBeforeClose).toBe(1);
    expect(received).toEqual([]);
  });
});
