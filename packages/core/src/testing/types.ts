import type { ChildProcess } from 'node:child_process';
import type { FastifyInstance, FastifyReply, FastifyRequest, HTTPMethods, onRouteHookHandler } from 'fastify';
import type { OpenApiDocument, OpenApiOperation, OpenApiParameter, RateLimit } from '../platform/http/types.ts';
import type { OrderStatus } from '@orders/contracts';
import type { OrderItem, StatusHistoryEntry } from '../modules/orders/index.ts';
import type { Product } from '../modules/catalog/index.ts';
import type { CacheLog, RedisClient } from '../platform/cache/types.ts';
import type { CursorPosition } from '../shared/pagination/types.ts';
import type { Logger } from 'pino';
import type { PrismaClient } from '../../generated/prisma/client.ts';

export type LogLine = Record<string, unknown>;

/** Service dependencies whose logger writes debug lines to memory; operationLines() are the start/finish lines. */
export interface LoggedServiceDeps {
  readonly prisma: PrismaClient;
  readonly logger: Logger;
  readonly operationLines: () => LogLine[];
}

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
  readonly products: Product[];
}

export interface FixtureOrder {
  readonly userId: number;
  readonly idempotencyKey: string;
  readonly createdAt: Date;
  readonly status?: OrderStatus;
  readonly items: readonly OrderItem[];
  /** The status history; defaults to the one CREATED entry at createdAt. */
  readonly history?: readonly StatusHistoryEntry[];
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

export interface OutboxRowState {
  readonly type: string;
  readonly version: number;
  readonly payload: unknown;
  readonly processedAt: Date | null;
  readonly attempts: number;
  readonly lastError: string | null;
  /** The x-request-id of the request that wrote the event; null outside a request. */
  readonly requestId: string | null;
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

/** An index or a constraint of a table and its definition (pg_get_indexdef / pg_get_constraintdef), as schema tests read it. */
export interface DefinitionRow {
  readonly table: string;
  readonly name: string;
  readonly definition: string;
}

/** A constraint of a table and its column list, as schema tests read it. */
export interface ConstraintColumnsRow {
  readonly table: string;
  readonly name: string;
  readonly columns: string;
}

/** A foreign key: its table and columns, the table it references and its ON DELETE action. */
export interface ForeignKeyRow {
  readonly name: string;
  readonly table: string;
  readonly columns: string;
  readonly references: string;
  readonly onDelete: string;
}

/** The idempotency columns of a product row (both NULL for a product created without the header). */
export interface ProductKeyRow {
  readonly id: number;
  readonly idempotencyKey: string | null;
  readonly requestHash: string | null;
}

/** A product as a test seeds it: id, name and price (the timestamps are set by the seeding helper). */
export type SeededProductRow = Pick<Product, 'id' | 'name' | 'priceMinor'>;

/** A history row without its generated id: what a test compares across runs. */
export type HistoryRowWithoutId = Omit<HistoryRow, 'id'>;

/** A cursor position with a label for the test name. */
export interface LabelledCursorPosition {
  readonly label: string;
  readonly position: CursorPosition;
}

/** An index name and its definition (pg_indexes), as schema tests read the indexes of one table. */
export type IndexNameDefinitionRow = Omit<DefinitionRow, 'table'>;

/** A users row without its password hash and timestamps, as schema and seed tests compare it. */
export type UserIdentityRow = Pick<UserRow, 'id' | 'email' | 'name'>;

/** A repository file read by a seam test: its path from the repository root and its text. */
export interface RepositoryFile {
  readonly path: string;
  readonly text: string;
}

/** The status and parsed body of an HTTP answer. */
export interface StatusAndBody {
  readonly status: number;
  readonly body: unknown;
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

export interface RouteCollector {
  /** Fills as routes are registered. */
  readonly routes: readonly RegisteredRoute[];
  readonly onRoute: onRouteHookHandler;
}

/**
 * What a child process reported after loading one package entry under a module ban: `reported` is what its script
 * printed as JSON (the load result or the banned import), `output` its whole stdout and stderr.
 */
export interface EntryLoadResult {
  readonly reported: unknown;
  readonly output: string;
}

/**
 * The code and path of one Zod issue. The same name and shape as contracts' test type of that name (contracts exports
 * only its src/index.ts, and that entry may not import its testing/ folder, so core cannot import it).
 */
export interface IssueSummary {
  readonly code: string;
  readonly path: readonly PropertyKey[];
}

/** What one route answered a request without credentials: its status and its challenge header. */
export interface RouteAnswer {
  readonly route: string;
  readonly status: number;
  readonly challenge: unknown;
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

/** A JSON value as a JSON Schema validator takes it. */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

/** Validates values against schemas inside one OpenAPI document, addressed by JSON-pointer segments. */
export interface DocumentValidator {
  readonly isValid: (schemaPointer: readonly string[], value: unknown) => Promise<boolean>;
  readonly close: () => void;
}

/** One example to check: the schema it must pass and where it sits in the document. */
export interface ExampleCheck {
  readonly location: string;
  readonly schemaPointer: readonly string[];
  /** False for an Example Object with no inline `value` (`externalValue`, `$ref`): nothing to check, so it fails. */
  readonly hasValue: boolean;
  readonly value: unknown;
}

/** What the OpenAPI guard checks a test app against. */
export interface OpenApiGuardOptions {
  readonly document: OpenApiDocument;
  /** Routes the document leaves out on purpose, as `METHOD /fastify/url` (e.g. `GET /health`). */
  readonly undocumentedRoutes: readonly string[];
  /** Routes a test registers itself, as `METHOD /fastify/url`; each must be under TEST_ROUTE_PREFIX and undocumented. */
  readonly testRoutes?: readonly string[];
}

/** One request and its response, as the guard sees them in onSend. */
export interface GuardedExchange {
  readonly validator: DocumentValidator;
  readonly request: FastifyRequest;
  readonly reply: FastifyReply;
  readonly body: string;
  readonly label: string;
}

/** A documented operation the exchange was routed to, with its JSON pointer in the document. */
export interface GuardedOperation {
  readonly operation: OpenApiOperation;
  readonly pointer: readonly string[];
}

/** A documented parameter and its index in the operation's `parameters`, which its JSON pointer needs. */
export interface IndexedParameter {
  readonly parameter: OpenApiParameter;
  readonly index: number;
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

/** Served routes (`METHOD /path`) without a README Endpoints row, and rows the app does not serve. */
export interface ReadmeRouteComparison {
  readonly undocumented: readonly string[];
  readonly stale: readonly string[];
}

export interface RateLimitTestAppOptions {
  readonly redis: RedisClient;
  readonly global: RateLimit;
  readonly credentials: RateLimit;
  readonly trustProxy?: readonly string[];
}
