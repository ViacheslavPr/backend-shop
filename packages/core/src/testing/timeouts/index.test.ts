import { describe, expect, it } from 'vitest';
import { sharedTestOptions } from '../../../../../vitest.shared.mts';
import {
  TEST_CLI_TIMEOUT_MS,
  TEST_POLL_MS,
  TEST_PROCESS_WAIT_MS,
  TEST_RACE_MS,
  TEST_TX_TIMEOUT_MS,
  TEST_WAIT_MS,
  TIMEOUT_SLACK_MS,
} from './index.ts';

/** Even the shortest wait spans this many polls, so a poll never decides a race on its own. */
const MIN_POLLS_PER_WAIT = 100;

describe('test timeouts', () => {
  it.each([
    ['TEST_WAIT_MS', TEST_WAIT_MS],
    ['TEST_PROCESS_WAIT_MS', TEST_PROCESS_WAIT_MS],
    ['TEST_CLI_TIMEOUT_MS', TEST_CLI_TIMEOUT_MS],
    ['TEST_TX_TIMEOUT_MS', TEST_TX_TIMEOUT_MS],
    ['TEST_RACE_MS', TEST_RACE_MS],
  ])('%s ends before the Vitest test timeout, so the helper reports the failure, not Vitest', (_name, waitMs) => {
    expect(waitMs).toBeLessThan(sharedTestOptions.testTimeout);
  });

  it('a gate transaction outlives the wait for its waiters, so the wait times out first with its snapshot', () => {
    expect(TEST_TX_TIMEOUT_MS).toBeGreaterThan(TEST_WAIT_MS);
  });

  it('a spawned service gets longer than an in-process wait, and a quick operation less', () => {
    expect(TEST_PROCESS_WAIT_MS).toBeGreaterThan(TEST_WAIT_MS);
    expect(TEST_RACE_MS).toBeLessThan(TEST_WAIT_MS);
  });

  it('a poll interval is far below the shortest wait it serves', () => {
    expect(TEST_POLL_MS * MIN_POLLS_PER_WAIT).toBeLessThanOrEqual(TEST_RACE_MS);
  });

  it('the slack past an own timeout stays below a quick operation, so a hang is still reported by the test', () => {
    expect(TIMEOUT_SLACK_MS).toBeGreaterThan(0);
    expect(TIMEOUT_SLACK_MS).toBeLessThan(TEST_RACE_MS);
  });
});
