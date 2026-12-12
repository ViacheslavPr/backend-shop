import { createServer } from 'node:net';

/** Every test server and every unreachable URL listens on, or points at, the loopback interface. */
export const LOOPBACK = '127.0.0.1';
/** Port 0 asks the OS for any free port. */
export const ANY_PORT = 0;

/** Whether a server could listen on `port` of the loopback interface right now (it is closed again at once). */
export async function canBind(port: number): Promise<boolean> {
  const server = createServer();
  return new Promise<boolean>((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, LOOPBACK, () => server.close(() => resolve(true)));
  });
}

/** Asks the OS for a currently unused port; it may be taken again before the caller binds it. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(ANY_PORT, LOOPBACK, resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === 'string') {
    throw new Error('no port assigned');
  }
  return address.port;
}
