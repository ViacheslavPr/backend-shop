import { testPrisma } from '../db/truncate/index.ts';
import type { Tx } from '../../index.ts';
import type { GateEnding, GateOrder, GateProduct, LockGate } from '../types.ts';
import { deferred } from '../deferred/index.ts';
import { GateRollback } from '../gate-rollback/index.ts';
import { lockGateOf, waitForLockWaiters } from '../lock-gate/index.ts';
import { TEST_TX_TIMEOUT_MS } from '../timeouts/index.ts';
import type { NewUser } from '../../modules/auth/types.ts';

const GATE_ENDINGS: Readonly<Record<GateEnding, () => void>> = {
  commit: () => undefined,
  rollback: () => {
    throw new GateRollback('gate rolled back on purpose');
  },
};

function endGate(ending: GateEnding): void {
  GATE_ENDINGS[ending]();
}

/** Awaits the gate transaction; its own deliberate rollback is the expected outcome, anything else propagates. */
async function finishGate(gateTx: Promise<unknown>): Promise<void> {
  try {
    await gateTx;
  } catch (error: unknown) {
    if (!(error instanceof GateRollback)) {
      throw error;
    }
  }
}

/**
 * Runs `contenders` while a separate transaction (the gate) holds the locks taken by `lock`: the gate commits
 * only after `waiters` backends are blocked behind it, so every contender has started its work (and, without a
 * lock of its own, already read the rows) before any of them can write. Settlements are attached before the gate
 * opens, so an early rejection is never unhandled.
 */
async function settleBehindGate<T>(
  lock: (tx: Tx) => Promise<unknown>,
  waiters: number,
  contenders: (gate: LockGate) => readonly Promise<T>[],
  ending: GateEnding = 'commit',
): Promise<PromiseSettledResult<T>[]> {
  const gate = deferred();
  const locked = deferred<LockGate>();
  const gateTx = finishGate(
    testPrisma.$transaction(
      async (tx) => {
        await lock(tx);
        locked.resolve(await lockGateOf(tx));
        await gate.promise;
        endGate(ending);
      },
      { timeout: TEST_TX_TIMEOUT_MS },
    ),
  );
  const lockGate = await locked.promise;
  let settled: Promise<PromiseSettledResult<T>[]> = Promise.resolve([]);
  try {
    // Inside try: a contender that throws synchronously must still open the gate.
    const started = contenders(lockGate);
    settled = Promise.allSettled(started);
    await waitForLockWaiters(lockGate, waiters, started);
  } finally {
    gate.resolve();
    await gateTx;
  }
  return settled;
}

/** The fulfilled values of `results`, in order; any rejection fails the test with its reason. */
function fulfilledValues<T>(results: readonly PromiseSettledResult<T>[]): T[] {
  return results.map((result) => {
    if (result.status === 'rejected') {
      throw new Error('A raced contender was rejected', { cause: result.reason });
    }
    return result.value;
  });
}

/** {@link settleBehindGate} with the gate holding `SELECT ... FOR UPDATE` on products row `productId`. */
export async function raceBehindRowLock<T>(
  productId: number,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<T[]> {
  const results = await settleBehindGate(
    async (tx) => tx.$queryRaw`SELECT id FROM products WHERE id = ${productId} FOR UPDATE`,
    waiters,
    contenders,
  );
  return fulfilledValues(results);
}

/** {@link settleBehindGate} with the gate holding `SELECT ... FOR UPDATE` on refresh_tokens row `tokenId`. */
export async function raceBehindRefreshTokenLock<T>(
  tokenId: string,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(
    async (tx) => tx.$queryRaw`SELECT id FROM refresh_tokens WHERE id = ${tokenId}::uuid FOR UPDATE`,
    waiters,
    contenders,
  );
}

/**
 * {@link settleBehindGate} with the gate holding an uncommitted INSERT of a users row with `email`: a contender's
 * existence check sees no such user, its own INSERT waits on the unique index and fails once the gate commits.
 */
export async function raceBehindUncommittedUser<T>(
  user: NewUser,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(async (tx) => tx.user.create({ data: user }), waiters, contenders);
}

/**
 * Like {@link raceBehindRefreshTokenLock}, but starts the contenders one at a time: contender i is started only
 * once i earlier contenders are blocked, so they queue for the lock — and acquire it after the gate — in the
 * given order (PostgreSQL grants a contended row lock to waiters first come, first served).
 */
export async function queueBehindRefreshTokenLock<T>(
  tokenId: string,
  contenders: readonly (() => Promise<T>)[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(
    async (tx) => tx.$queryRaw`SELECT id FROM refresh_tokens WHERE id = ${tokenId}::uuid FOR UPDATE`,
    contenders.length,
    (gate) => startInQueue(gate, contenders),
  );
}

/**
 * Starts `contenders` in order, each after all earlier ones are blocked behind `gate`; returns them all at once.
 * Every "blocked" wait is awaited by the next contender (the caller waits for the last one), so none floats.
 */
function startInQueue<T>(gate: LockGate, contenders: readonly (() => Promise<T>)[]): readonly Promise<T>[] {
  const queue: Promise<T>[] = [];
  contenders.forEach((start) => {
    const ahead = [...queue];
    queue.push(startBehind(gate, ahead, start));
  });
  return queue;
}

/** Starts `start` once every contender in `ahead` is blocked behind `gate`. */
async function startBehind<T>(gate: LockGate, ahead: readonly Promise<T>[], start: () => Promise<T>): Promise<T> {
  for (let blocked = 1; blocked <= ahead.length; blocked += 1) {
    await waitForLockWaiters(gate, blocked, ahead);
  }
  return start();
}

/**
 * {@link settleBehindGate} with the gate holding an uncommitted INSERT of an orders row with the contenders'
 * (user_id, idempotency_key): every contender's existence check sees no order and its own INSERT waits on the
 * unique index. `ending` = 'rollback' → the row vanishes and the contenders race among themselves (one wins, the
 * rest hit the unique violation behind the winner); 'commit' → the gate's row wins and every contender loses.
 */
export async function raceBehindUncommittedOrder<T>(
  order: GateOrder,
  ending: GateEnding,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(async (tx) => tx.order.create({ data: order }), waiters, contenders, ending);
}

/**
 * {@link settleBehindGate} with the gate holding `SELECT ... FOR UPDATE` on orders row `orderId`: a plain read
 * of the order is not blocked, so every contender has read the current status before any of them can write it.
 */
export async function raceBehindOrderLock<T>(
  orderId: number,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(
    async (tx) => tx.$queryRaw`SELECT id FROM orders WHERE id = ${orderId} FOR UPDATE`,
    waiters,
    contenders,
  );
}

/**
 * {@link settleBehindGate} with the gate holding an uncommitted INSERT of a products row with the contenders'
 * idempotency key: a contender's key lookup sees no product and its own INSERT waits on the unique index, then fails
 * with a unique violation once the gate commits (the deterministic form of losing the create race).
 */
export async function raceBehindUncommittedProduct<T>(
  product: GateProduct,
  waiters: number,
  contenders: () => readonly Promise<T>[],
): Promise<PromiseSettledResult<T>[]> {
  return settleBehindGate(async (tx) => tx.product.create({ data: product }), waiters, contenders);
}
