import { freePort, LOOPBACK } from '../../http/free-port/index.ts';
import { testDatabaseUrl } from '../truncate/index.ts';

/** The test database URL (same credentials and database name) pointed at another port on the loopback host. */
export function databaseUrlOnPort(port: number): string {
  const url = new URL(testDatabaseUrl);
  url.hostname = LOOPBACK;
  url.port = String(port);
  return url.toString();
}

/** The test database URL with its port moved to a closed one: every connection is refused. */
export async function unreachableDatabaseUrl(): Promise<string> {
  return databaseUrlOnPort(await freePort());
}
