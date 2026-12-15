import { createServer } from 'node:net';
import type { Socket } from 'node:net';
import { ANY_PORT, LOOPBACK } from '../free-port/index.ts';
import type { SilentServer } from '../../types.ts';

// A client reset when the test closes the server is expected; without a listener it would crash the run.
function ignoreClientReset(): void {}

/**
 * A TCP server that accepts every connection and never sends a byte: to a client it is a blackholed host past the
 * TCP handshake, so only the client's own timeout can end its wait.
 */
export async function startSilentServer(): Promise<SilentServer> {
  const sockets = new Set<Socket>();
  let accepted = 0;
  const server = createServer((socket) => {
    accepted += 1;
    sockets.add(socket);
    socket.on('error', ignoreClientReset);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(ANY_PORT, LOOPBACK, resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('no port assigned');
  }
  return {
    port: address.port,
    acceptedConnections: () => accepted,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    },
  };
}
