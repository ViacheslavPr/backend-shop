import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { CANNOT_CONNECT_NOW } from '../../../platform/db/db-unavailable/index.ts';
import { ANY_PORT, LOOPBACK } from '../../http/free-port/index.ts';
import type { PostgresRefusal } from '../../types.ts';

/** What a real Postgres answers past max_connections, and while it is still starting up. */
export const TOO_MANY_CLIENTS: PostgresRefusal = { sqlState: '53300', message: 'sorry, too many clients already' };
export const STARTING_UP: PostgresRefusal = {
  sqlState: CANNOT_CONNECT_NOW,
  message: 'the database system is starting up',
};

/** Backend message type of an ErrorResponse in the PostgreSQL wire protocol. */
const ERROR_RESPONSE_TYPE = 'E';
/** The Int32 length that follows the type byte counts itself. */
const LENGTH_FIELD_BYTES = 4;
/** Field tags of an ErrorResponse: severity (localized), severity (never localized), SQLSTATE, message. */
const SEVERITY_FIELD = 'S';
const SEVERITY_NON_LOCALIZED_FIELD = 'V';
const SQLSTATE_FIELD = 'C';
const MESSAGE_FIELD = 'M';
const FATAL = 'FATAL';
const TERMINATOR = Buffer.from([0]);

// A client reset when the server closes is expected; without a listener it would crash the run.
function ignoreClientReset(): void {}

/** Resolves once `server` listens on a free loopback port; rejects with the error if it cannot. */
async function listenOnFreePort(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(ANY_PORT, LOOPBACK, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('no port assigned');
  }
  return address.port;
}

/**
 * A loopback TCP server that stands in for a Postgres host and hands every accepted socket to `onConnection`, for as
 * long as `use` runs.
 */
export async function withFakePostgres<T>(
  onConnection: (socket: Socket) => void,
  use: (port: number) => Promise<T>,
): Promise<T> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', ignoreClientReset);
    onConnection(socket);
  });
  await listenOnFreePort(server);
  try {
    return await use(portOf(server));
  } finally {
    // A half-closed socket would keep server.close waiting forever.
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function errorField(tag: string, value: string): Buffer {
  return Buffer.concat([Buffer.from(tag), Buffer.from(value), TERMINATOR]);
}

function fatalErrorResponse({ sqlState, message }: PostgresRefusal): Buffer {
  const fields = Buffer.concat([
    errorField(SEVERITY_FIELD, FATAL),
    errorField(SEVERITY_NON_LOCALIZED_FIELD, FATAL),
    errorField(SQLSTATE_FIELD, sqlState),
    errorField(MESSAGE_FIELD, message),
    TERMINATOR,
  ]);
  const length = Buffer.alloc(LENGTH_FIELD_BYTES);
  length.writeInt32BE(LENGTH_FIELD_BYTES + fields.length);
  return Buffer.concat([Buffer.from(ERROR_RESPONSE_TYPE), length, fields]);
}

/**
 * A connection handler that answers the client's startup message with a FATAL ErrorResponse and closes, as Postgres
 * does when it refuses a connection.
 */
export function rejectStartup(refusal: PostgresRefusal): (socket: Socket) => void {
  return (socket) => {
    socket.once('data', () => socket.end(fatalErrorResponse(refusal)));
  };
}
