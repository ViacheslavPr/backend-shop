import { freePort, LOOPBACK } from '../../http/free-port/index.ts';
import { testRedisUrl } from '../test-env/index.ts';

/** The test Redis URL (same database index, 15) pointed at another port on the loopback host. */
export function redisUrlOnPort(port: number): string {
  const url = new URL(testRedisUrl);
  url.hostname = LOOPBACK;
  url.port = String(port);
  return url.toString();
}

/** The test Redis URL with its port moved to a closed one: every connection is refused. */
export async function unreachableRedisUrl(): Promise<string> {
  return redisUrlOnPort(await freePort());
}
