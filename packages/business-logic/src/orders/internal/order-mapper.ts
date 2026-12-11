import { OrderStatus } from '@orders/contracts';
import type { OrderHead, RawOrderRow } from '../../types.ts';

export function toOrderHead(row: RawOrderRow): OrderHead {
  return {
    id: narrow(row.id, isNumber, 'id'),
    userId: narrow(row.user_id, isNumber, 'user_id'),
    status: toOrderStatus(row.status),
    createdAt: narrow(row.created_at, isDate, 'created_at'),
    positionCreatedAt: narrow(row.position_created_at, isString, 'position_created_at'),
    totalMinor: toSafeTotalMinor(narrow(row.total_minor, isBigint, 'total_minor')),
  };
}

/** A total beyond 2^53 − 1 would silently lose precision as a number, so it is a hard error instead. */
function toSafeTotalMinor(total: bigint): number {
  const totalMinor = Number(total);
  if (!Number.isSafeInteger(totalMinor)) {
    throw new RangeError(`totalMinor ${total.toString()} exceeds Number.MAX_SAFE_INTEGER`);
  }
  return totalMinor;
}

function toOrderStatus(value: unknown): OrderStatus {
  const parsed = OrderStatus.safeParse(value);
  if (!parsed.success) {
    throw unexpectedColumn('status', value);
  }
  return parsed.data;
}

function narrow<T>(value: unknown, isType: (candidate: unknown) => candidate is T, column: string): T {
  if (!isType(value)) {
    throw unexpectedColumn(column, value);
  }
  return value;
}

function unexpectedColumn(column: string, value: unknown): Error {
  return new Error(`orders query returned an unexpected ${column}: ${typeof value}`);
}

function isNumber(candidate: unknown): candidate is number {
  return typeof candidate === 'number';
}

function isString(candidate: unknown): candidate is string {
  return typeof candidate === 'string';
}

function isBigint(candidate: unknown): candidate is bigint {
  return typeof candidate === 'bigint';
}

function isDate(candidate: unknown): candidate is Date {
  return candidate instanceof Date;
}
