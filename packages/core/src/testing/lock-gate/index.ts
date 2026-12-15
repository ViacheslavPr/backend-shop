import { setTimeout as sleep } from 'node:timers/promises';
import { testPrisma } from '../db/truncate/index.ts';
import type { Tx } from '../../index.ts';
import type { ContenderSettlements, LockGate } from '../types.ts';
import { TEST_POLL_MS, TEST_WAIT_MS } from '../timeouts/index.ts';

/** The gate is the transaction running on `tx`; {@link waitForLockWaiters} counts only backends blocked behind it. */
export async function lockGateOf(tx: Tx): Promise<LockGate> {
  const rows = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  const pid = rows[0]?.pid;
  if (pid === undefined) {
    throw new Error('pg_backend_pid() returned no row');
  }
  return { pid };
}

/**
 * Backends blocked behind the gate: waiting on a lock it holds, or queued behind such a waiter (a second
 * contender for a row lock waits on the first contender's tuple lock, not on the gate). Lock waits elsewhere in
 * the database (other holders, autovacuum, another test process) are not counted, nor is this poll itself.
 */
export async function lockWaitersBehind(gate: LockGate): Promise<number> {
  const rows = await testPrisma.$queryRaw<{ waiting: number }[]>`
    WITH RECURSIVE behind_gate(pid) AS (
      SELECT pid FROM pg_stat_activity WHERE ${gate.pid}::int = ANY (pg_blocking_pids(pid))
      UNION
      SELECT activity.pid
      FROM pg_stat_activity AS activity
      JOIN behind_gate ON behind_gate.pid = ANY (pg_blocking_pids(activity.pid))
    )
    SELECT count(*)::int AS waiting FROM behind_gate WHERE pid <> pg_backend_pid()`;
  return rows[0]?.waiting ?? 0;
}

/** Every backend of the test database, for the timeout message: who waits on what, and who blocks whom. */
async function lockSnapshot(): Promise<string> {
  const rows = await testPrisma.$queryRaw<Record<string, unknown>[]>`
    SELECT pid, pid = pg_backend_pid() AS poller, backend_type, state, wait_event_type, wait_event,
           pg_blocking_pids(pid)::text AS blocked_by, left(query, 120) AS query
    FROM pg_stat_activity
    WHERE datname = current_database()
    ORDER BY pid`;
  return rows.map((row) => JSON.stringify(row)).join('\n');
}

/** Stores the settlement of `promise` at `index`; never rejects, so starting it with `void` is safe. */
async function recordSettlement(
  settlements: (PromiseSettledResult<unknown> | undefined)[],
  index: number,
  promise: Promise<unknown>,
): Promise<void> {
  try {
    settlements[index] = { status: 'fulfilled', value: await promise };
  } catch (reason: unknown) {
    settlements[index] = { status: 'rejected', reason };
  }
}

/** Settlement of each promise so far (`undefined` while pending); attaching it never leaves a rejection unhandled. */
function trackSettlements(promises: readonly Promise<unknown>[]): ContenderSettlements {
  const settlements: (PromiseSettledResult<unknown> | undefined)[] = promises.map(() => undefined);
  promises.forEach((promise, index) => {
    void recordSettlement(settlements, index, promise);
  });
  return settlements;
}

/** Throws once fewer than `count` contenders are still pending: the count can then never be reached. */
function assertReachable(settlements: ContenderSettlements, contenderCount: number, count: number): void {
  const settled = settlements.filter((settlement) => settlement !== undefined);
  if (contenderCount - settled.length >= count) {
    return;
  }
  throw new Error(
    `${settled.length} of ${contenderCount} contenders settled before ${count} were blocked behind the gate`,
    {
      cause: settled,
    },
  );
}

/** Throws past `deadline`, with a pg_stat_activity snapshot. */
async function assertBeforeDeadline(deadline: number, gate: LockGate, count: number): Promise<void> {
  if (Date.now() <= deadline) {
    return;
  }
  throw new Error(
    `Timed out waiting for ${count} backends blocked behind the gate (pid ${gate.pid}); pg_stat_activity:\n${await lockSnapshot()}`,
  );
}

/**
 * Resolves once at least `count` backends are blocked behind `gate`. `contenders` are the operations expected to
 * block: once fewer than `count` of them are still pending, the count can never be reached, so it rejects at once
 * with their settlements as the cause (e.g. a contender whose transaction could not even start). Throws after
 * TEST_WAIT_MS with a pg_stat_activity snapshot.
 */
export async function waitForLockWaiters(
  gate: LockGate,
  count: number,
  contenders: readonly Promise<unknown>[],
): Promise<void> {
  const settlements = trackSettlements(contenders);
  const deadline = Date.now() + TEST_WAIT_MS;
  while ((await lockWaitersBehind(gate)) < count) {
    assertReachable(settlements, contenders.length, count);
    await assertBeforeDeadline(deadline, gate, count);
    await sleep(TEST_POLL_MS);
  }
}
