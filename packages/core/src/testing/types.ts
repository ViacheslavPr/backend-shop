import type { ChildProcess } from 'node:child_process';
import type { FastifyInstance, HTTPMethods } from 'fastify';
import type { OrderStatus } from '@orders/contracts';
import type { OrderItem } from '../modules/orders/index.ts';
import type { CacheLog } from '../platform/cache/types.ts';

export type LogLine = Record<string, unknown>;

export interface LogSink {
  readonly destination: { write(chunk: string): void };
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  readonly logLines: () => LogLine[];
}

export interface ServiceExit {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
}

export interface ServiceProcess {
  readonly child: ChildProcess;
  // stdout and stderr interleaved as received.
  readonly output: () => string;
  readonly exited: Promise<ServiceExit>;
}

export interface ServiceProcessOptions {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
  // Script path relative to cwd.
  readonly entry?: string;
}

/**
 * What a rejected Prisma operation reports, normalised for exact assertions.
 *
 * Prisma 7.10 with @prisma/adapter-pg puts the driver error into
 * `PrismaClientKnownRequestError.meta.driverAdapterError` (a DriverAdapterError whose `cause` holds
 * `kind`, `originalCode` (SQLSTATE), `originalMessage` and, for unique/FK/restrict violations,
 * `constraint.index` = PostgreSQL constraint name). There is no `meta.target` in adapter mode.
 */
export interface DbErrorInfo {
  readonly prismaCode: string;
  readonly kind: string | undefined;
  readonly pgCode: string | undefined;
  readonly constraint: string | undefined;
  readonly pgMessage: string | undefined;
}

export interface OrderRow {
  readonly id: number;
  readonly userId: number;
  readonly status: OrderStatus;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly createdAt: Date;
}

export interface ItemRow {
  readonly orderId: number;
  readonly productId: number;
  readonly quantity: number;
  readonly unitPriceMinor: number;
}

export interface HistoryRow {
  readonly id: number;
  readonly orderId: number;
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
  readonly changedAt: Date;
}

export interface DbState {
  readonly orders: OrderRow[];
  readonly items: ItemRow[];
  readonly history: HistoryRow[];
  readonly outbox: OutboxRowState[];
  readonly products: ProductRow[];
}

/** One status-history row of a fixture order. */
export interface FixtureHistoryStep {
  readonly fromStatus: OrderStatus | null;
  readonly toStatus: OrderStatus;
  readonly changedAt: Date;
}

export interface FixtureOrder {
  readonly userId: number;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
  readonly status?: OrderStatus;
  readonly items: readonly OrderItem[];
  /** The status history; defaults to the one CREATED entry at createdAt. */
  readonly history?: readonly FixtureHistoryStep[];
}

/** A users row as a test reads it back: every column. */
export interface UserRow {
  readonly id: number;
  readonly email: string;
  readonly name: string;
  readonly passwordHash: string;
  readonly createdAt: Date;
}

/** A refresh_tokens row as a test reads it back: every column. */
export interface RefreshTokenRow {
  readonly id: string;
  readonly userId: number;
  readonly familyId: string;
  readonly tokenHash: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly revokedAt: Date | null;
  readonly replacedById: string | null;
}

export interface ProductRow {
  readonly id: number;
  readonly name: string;
  readonly priceMinor: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface OutboxRowState {
  readonly type: string;
  readonly version: number;
  readonly payload: unknown;
  readonly processedAt: Date | null;
  readonly attempts: number;
  readonly lastError: string | null;
}

/** A keyed products row a gate transaction inserts and holds uncommitted. */
export interface GateProduct {
  readonly name: string;
  readonly priceMinor: number;
  readonly idempotencyKey: string;
  readonly requestHash: string;
}

export interface GateOrder {
  readonly userId: number;
  readonly idempotencyKey: string;
  readonly requestHash: string;
}

export interface WarnEntry {
  readonly context: object;
  readonly message: string;
}

export interface RecordingLog extends CacheLog {
  readonly entries: readonly WarnEntry[];
}

export interface TestApp {
  readonly app: FastifyInstance;
  // Raw chunks written by the logger; tests clear it with `rawLines.length = 0`.
  readonly rawLines: string[];
  readonly logLines: () => LogLine[];
  readonly close: () => Promise<void>;
}

export interface CliResult {
  readonly status: number | null;
  readonly output: string;
}

/** The backend running a gate transaction; lock waiters are counted only behind it. */
export interface LockGate {
  readonly pid: number;
}

/** Settlement of each contender so far, by index; `undefined` while it is still pending. */
export type ContenderSettlements = readonly (PromiseSettledResult<unknown> | undefined)[];

/** How the gate transaction ends once the contenders are blocked: its writes become visible, or vanish. */
export type GateEnding = 'commit' | 'rollback';

/** One column of information_schema.columns as the schema tests read it. */
export interface ColumnRow {
  readonly table: string;
  readonly column: string;
  readonly dataType: string;
  readonly udtName: string;
  readonly nullable: string;
  readonly columnDefault: string | null;
  readonly precision: number | null;
}

/** The NOT NULL idempotency columns every fixture order needs. */
export interface OrderKeys {
  readonly idempotencyKey: string;
  readonly requestHash: string;
}

/** An environment as a config parser receives it: unset variables are `undefined`. */
export type TestEnv = Readonly<Record<string, string | undefined>>;

/** A TCP server that accepts connections and never answers (a blackholed host past the handshake). */
export interface SilentServer {
  readonly port: number;
  /** Connections accepted so far: proves a client reached the server, so its failure is a timeout, not a refusal. */
  readonly acceptedConnections: () => number;
  /** Destroys every open connection, then stops listening. */
  readonly close: () => Promise<void>;
}

/** What an operation resolved with and how long it took, in ms. */
export interface Timed<T> {
  readonly result: T;
  readonly elapsedMs: number;
}

/** A real error some database operation rejected with, named after how it was provoked. */
export interface CapturedFailure {
  readonly name: string;
  readonly error: unknown;
}

/** A promise the test settles by hand: a gate that holds an operation in flight until the test opens it. */
export interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

/** What a test opened and must release in afterEach (see createTracker). */
export interface Tracker<T> {
  /** Remembers `item` and returns it, so a call can wrap the expression that opens it. */
  readonly track: (item: T) => T;
  /** Releases every tracked item and forgets it. */
  readonly releaseAll: () => void;
}

export interface WaitUntilOptions {
  readonly timeoutMs: number;
  /** Named in the default timeout message. */
  readonly what: string;
  /** The error thrown at the deadline instead of the default one (to report state, such as process output). */
  readonly timeoutError?: () => Error;
}

/** The 401 problem an auth hook answers with: the request path and the `www-authenticate` challenge it must carry. */
export interface ExpectedUnauthorized {
  readonly url: string;
  readonly challenge: string;
}

/** How a Postgres server refuses a new session: the SQLSTATE and message of its FATAL ErrorResponse. */
export interface PostgresRefusal {
  readonly sqlState: string;
  readonly message: string;
}

/** One method of one route the app registered (see collectRoutes). */
export interface RegisteredRoute {
  readonly method: HTTPMethods;
  readonly url: string;
}

/** A valid request to one database-backed route: `route` is the registered pattern, `url` the concrete path. */
export interface DatabaseRouteRequest {
  readonly method: HTTPMethods;
  readonly route: string;
  readonly url: string;
}

/** What one database-backed route answered, comparable as a whole. */
export interface DatabaseAnswer {
  readonly route: string;
  readonly status: number;
  readonly retryAfter: unknown;
  readonly body: unknown;
}

/** What the README helpers need of a service's env schema: a Zod object exposes its keys as `shape`. */
export interface EnvSchemaShape {
  readonly shape: Readonly<Record<string, unknown>>;
}

/** One row of a service README's Configuration table. */
export interface ReadmeConfigRow {
  readonly name: string;
  /** The default cell without backticks; `-` when the variable has no default. */
  readonly defaultValue: string;
}

/** Schema keys the README does not document, and README rows the schema does not declare. */
export interface ReadmeSchemaComparison {
  readonly undocumented: readonly string[];
  readonly stale: readonly string[];
}
