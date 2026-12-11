import { prepareTestRedis } from '../src/testing/prepare.ts';

/** Runs once before all test files: test-Redis guard + PING + live check that the connection is on DB 15. */
export async function setup(): Promise<void> {
  await prepareTestRedis();
}
