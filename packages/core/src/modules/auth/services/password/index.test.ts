import { describe, expect, it } from 'vitest';
import { ANNA, LEGACY_PASSWORD_HASH } from '../../../../testing/users/index.ts';
import { DUMMY_PASSWORD_HASH, hashPassword, isPasswordValid } from './index.ts';

// Login must not reveal which accounts carry the legacy marker: rejecting one has to cost what rejecting a wrong
// password costs, a full argon2 verify. argon2 runs on libuv's thread pool, so the cost is measured as this process's
// CPU time (every thread), not wall time: waiting behind other work does not count, and the gap between "verified"
// (milliseconds of hashing) and "returned at once" (well under one) is an order of magnitude.

const PASSWORD = ANNA.password;
const MEASURED_RUNS = 5;
/** The legacy rejection must cost at least this share of a real verify; skipping argon2 costs about 1%. */
const MIN_COST_SHARE = 0.5;
/** process.cpuUsage() reports microseconds. */
const MICROSECONDS_PER_MS = 1_000;

/** CPU time of one isPasswordValid call in ms, and its answer. */
async function cpuMsOf(passwordHash: string): Promise<{ readonly isValid: boolean; readonly cpuMs: number }> {
  const startedAt = process.cpuUsage();
  const isValid = await isPasswordValid(passwordHash, PASSWORD);
  const { user, system } = process.cpuUsage(startedAt);
  return { isValid, cpuMs: (user + system) / MICROSECONDS_PER_MS };
}

function median(values: readonly number[]): number {
  const sorted = [...values].toSorted((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

describe('isPasswordValid', () => {
  it('accepts the password a hash was made from and rejects another one', async () => {
    // Arrange
    const passwordHash = await hashPassword(PASSWORD);

    // Act + Assert
    expect([
      await isPasswordValid(passwordHash, PASSWORD),
      await isPasswordValid(passwordHash, `${PASSWORD}!`),
    ]).toEqual([true, false]);
  });

  it('rejects the legacy marker, whatever the password, without a library error', async () => {
    expect([
      await isPasswordValid(LEGACY_PASSWORD_HASH, PASSWORD),
      await isPasswordValid(LEGACY_PASSWORD_HASH, LEGACY_PASSWORD_HASH),
    ]).toEqual([false, false]);
  });

  it('spends a full argon2 verify on the legacy marker: its CPU cost is comparable to a mismatch against DUMMY_PASSWORD_HASH', async () => {
    // Arrange: one warm-up of each path
    await cpuMsOf(LEGACY_PASSWORD_HASH);
    await cpuMsOf(DUMMY_PASSWORD_HASH);
    const legacyMs: number[] = [];
    const dummyMs: number[] = [];

    // Act
    for (let run = 0; run < MEASURED_RUNS; run += 1) {
      const legacy = await cpuMsOf(LEGACY_PASSWORD_HASH);
      const dummy = await cpuMsOf(DUMMY_PASSWORD_HASH);
      expect([legacy.isValid, dummy.isValid]).toEqual([false, false]);
      legacyMs.push(legacy.cpuMs);
      dummyMs.push(dummy.cpuMs);
    }

    // Assert
    expect(median(legacyMs)).toBeGreaterThanOrEqual(median(dummyMs) * MIN_COST_SHARE);
  });
});
