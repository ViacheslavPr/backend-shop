import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { RepositoryFile } from '../../testing/types.ts';

// Every meaningful number has one named source (F19). Three rules over every `const NAME = <number expression>`:
// (a) the same name and value in two files is a copy that can drift; (b) a known concept (CONCEPTS) is declared only
// in its owner, and neither its value in the same unit nor a name its aliases match appears under an unregistered
// name; (c) vitest configs take their numbers from the shared options instead of writing them inline.
// F21 adds the same for text and the config objects of tests: (d) a string or regex const with the same name and value
// in two files is a copy; (e) a known text concept (TEXT_CONCEPTS) is declared only in its owner, and its value under
// no other name; (f) test code gives the config options of CONFIG_KEYS a name, never a number literal, unless the
// file and option are in ALLOWED_CONFIG_LITERALS; (g) test code writes no wire name of WIRE_LITERALS (the API key
// header, the Bearer scheme, the JSON and problem+json media types and their matchers) as a literal, unless the
// file and literal are in ALLOWED_WIRE_LITERALS.

/** Exceptions to rule (a); each entry must say why the copy is unavoidable. */
const ALLOWED_DUPLICATES: readonly string[] = [];

/** Exceptions to rule (d), by `NAME = literal`, each with the reason the copy is unavoidable. */
const ALLOWED_TEXT_DUPLICATES: Readonly<Record<string, string>> = {
  "ACUTE_NFC = '\u00E9'":
    'contracts tests may not import core or an app, and contracts test fixtures are no package export',
  "ACUTE_NFD = 'e\u0301'":
    'contracts tests may not import core or an app, and contracts test fixtures are no package export',
};

/** Exceptions to rule (f), by `path: option`: a number the case itself is about, not a copy of a setting. */
const ALLOWED_CONFIG_LITERALS: Readonly<Record<string, string>> = {
  'apps/public-api/src/config/index.test.ts: shutdownTimeoutMs':
    'the parsed value of the SHUTDOWN_TIMEOUT_MS string the case sets',
  'apps/private-api/src/config/index.test.ts: shutdownTimeoutMs':
    'the parsed value of the SHUTDOWN_TIMEOUT_MS string the case sets',
  'apps/worker/src/config/index.test.ts: shutdownTimeoutMs': 'the parsed value of the env string the case sets',
  'apps/worker/src/config/index.test.ts: pollIntervalMs': 'the parsed value of the env string the case sets',
  'apps/worker/src/config/index.test.ts: batchSize': 'the parsed value of the env string the case sets',
  'apps/worker/src/config/index.test.ts: maxAttempts': 'the parsed value of the env string the case sets',
  'apps/worker/src/main.test.ts: pollIntervalMs': 'the POLL_INTERVAL_MS the spawned worker is started with',
  'apps/worker/src/outbox/store/claim-batch/index.test.ts: batchSize': 'the batch size each claim case is about',
  'apps/worker/src/outbox/store/claim-batch/index.test.ts: maxAttempts': 'the attempt limit each claim case is about',
  'apps/worker/src/outbox/processing/process-batch/index.test.ts: batchSize': 'the batch size each case drains with',
  'apps/worker/src/outbox/processing/process-batch/index.test.ts: maxAttempts': 'the attempt limit each case exhausts',
};

/** Exceptions to rule (g), by `path: literal`: where the literal itself is the subject. A stale entry fails. */
const ALLOWED_WIRE_LITERALS: Readonly<Record<string, string>> = {
  "packages/contracts/src/index.test.ts: 'x-api-key'": 'the owner pin of API_KEY_HEADER',
  "packages/contracts/src/index.test.ts: 'Bearer'": 'the owner pin of TOKEN_TYPE_BEARER',
  'packages/contracts/src/auth/index.test.ts: "Bearer"': 'a test title naming the literal type',
  'packages/core/src/platform/logger/create-logger/index.test.ts: "x-api-key"':
    'a test title naming the redacted header path',
  'packages/core/src/testing/http/problem/index.ts: /^application\\/json/': 'the declaration of JSON_CONTENT',
  'packages/core/src/testing/http/problem/index.ts: /^application\\/problem\\+json/': 'the declaration of PROBLEM_JSON',
  'apps/private-api/src/testing/api-key/index.ts: "x-api-key"':
    'EXPECTED_API_KEY_CHALLENGE, the spec oracle of the challenge text',
  "apps/public-api/src/auth/authenticate/index.test.ts: 'Bearer'": 'malformed input: the scheme without a token',
  "apps/public-api/src/auth/authenticate/index.test.ts: 'Bearer '": 'malformed input: the scheme and one space',
  'apps/public-api/src/auth/authenticate/index.test.ts: `Bearer  ${await validToken()}`': 'malformed input: two spaces',
  'apps/public-api/src/auth/authenticate/index.test.ts: `Bearer ${await validToken()} `':
    'malformed input: a trailing space',
  "apps/public-api/src/auth/authenticate/index.test.ts: 'Bearer a b'": 'malformed input: a token with an inner space',
};

const REPO_ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const SCANNED_SOURCE_ROOTS = ['packages', 'apps'];
const PRISMA_DIR = 'packages/core/prisma/';
const VITEST_CONFIG = 'vitest.config.ts';
const SHARED_VITEST_OPTIONS = 'vitest.shared.mts';
const SKIPPED_DIRS = new Set(['node_modules', 'generated', 'dist']);

const NUMBER = String.raw`\d[\d_]*(?:\.\d+)?n?`;
const NUMERIC_EXPRESSION = String.raw`-?${NUMBER}(?:\s*[-+*/]\s*-?${NUMBER})*`;
/** `[export] const NAME[: type] = <expression of number literals> [as const][;]`, one per line. */
const NUMERIC_CONST = new RegExp(
  String.raw`^[ \t]*(?:export\s+)?const\s+([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*(${NUMERIC_EXPRESSION})\s*(?:as\s+const\s*)?(?:;|(?=[ \t]*(?:\/\/.*)?$))`,
  'gm',
);
/** An option written as a number literal (`testTimeout: 30_000`) instead of taken from the shared options. */
const INLINE_NUMERIC_OPTION = /^\s*(\w+)\s*:\s*-?\d/gm;

const QUOTED_TEXT = String.raw`'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|` + '`[^`$\\n]*`';
const REGEX_LITERAL = String.raw`\/(?:[^/\\\n]|\\.)+\/[a-z]*`;
/** `[export] const NAME[: type] = '<text>' | "<text>" | `<text>` | /<regex>/flags [as const][;]`, one per line. */
const TEXT_CONST = new RegExp(
  String.raw`^[ \t]*(?:export\s+)?const\s+([A-Za-z_]\w*)\s*(?::[^=\n]+)?=\s*(${QUOTED_TEXT}|${REGEX_LITERAL})\s*(?:as\s+const\s*)?(?:;|(?=[ \t]*(?:\/\/.*)?$))`,
  'gm',
);
/** A file of tests or of test helpers: where rule (f) looks for inline config numbers. */
const TEST_CODE = /(?:\.test\.ts$|\/testing\/)/;
/** This file: its scanner cases write copies on purpose. */
const GUARD_FILE = 'packages/core/src/seams/constants/index.test.ts';

/**
 * Name suffixes that carry a unit. A round number is a copy of a concept only in the same unit: `LOOP_WAIT_MS =
 * 10_000` copies a 10 s timeout, `PRICE_MINOR = 1_000` copies nothing.
 */
const UNIT_SUFFIXES = new Set([
  'MS',
  'SECONDS',
  'BYTES',
  'LENGTH',
  'STATUS',
  'QUANTITY',
  'LIMIT',
  'SIZE',
  'ITEMS',
  'PORT',
]);
const HTTP_STATUS = 'STATUS';
const REGISTRY_HINT = 'a copy of a known number: import the owner, or register it in CONCEPTS';

const CONTRACTS = 'packages/contracts/src/';
const CORE = 'packages/core/src/';
const STATUS = `${CORE}platform/http/request/status/index.ts`;
const TIMEOUTS = `${CORE}testing/timeouts/index.ts`;
const TIME = `${CORE}shared/time/index.ts`;
const REDIS_CLIENT = `${CORE}platform/cache/redis-client/index.ts`;
const WORKER_CONFIG = 'apps/worker/src/config/index.ts';
const BUILD_TEST_WORKER = 'apps/worker/src/testing/build-test-worker/index.ts';
const MARK_EVENT = 'apps/worker/src/outbox/store/mark-event/index.ts';
const SHUTDOWN = `${CORE}platform/process/lifecycle/shutdown/index.ts`;
const ORDER_HELPERS = `${CORE}testing/order-helpers/index.ts`;
const FAKE_URLS = `${CORE}testing/env/fake-urls/index.ts`;
const PROBLEM_HELPERS = `${CORE}testing/http/problem/index.ts`;
const PROCESS_BATCH = 'apps/worker/src/outbox/processing/process-batch/index.ts';
const CLASSIFY_ERROR = `${CORE}platform/http/errors/classify-error/index.ts`;
const BUILD_TEST_APP = 'apps/public-api/src/testing/build-test-app/index.ts';

interface Declaration {
  readonly path: string;
  readonly name: string;
  readonly value: number;
}

/** A named number with the one file allowed to declare it. */
interface Concept extends Declaration {
  /** Other names of this concept, guarded whatever their value: how a 0 or 1 concept is recognised under a new name. */
  readonly aliases?: RegExp;
  /** The unit when the name has no unit suffix (`OK`, `NOT_FOUND` are statuses). */
  readonly unit?: string;
  /** A value no unrelated number has by chance: under any name it is a copy. */
  readonly isDistinctive?: boolean;
}

/**
 * Known concepts and their owners. Entries sharing a value and a unit are different concepts that happen to be equal
 * (two 10 s timeouts): registering both is what lets a new copy under a third name in that unit fail.
 */
const CONCEPTS: readonly Concept[] = [
  { name: 'INT4_MAX', value: 2_147_483_647, path: `${CONTRACTS}shared/limits/index.ts`, isDistinctive: true },
  { name: 'EVENT_VERSION', value: 1, path: `${CONTRACTS}events/index.ts`, aliases: /VERSION$/ },
  { name: 'BODY_LIMIT_BYTES', value: 1_048_576, path: `${CORE}testing/http/body-limit/index.ts`, isDistinctive: true },
  { name: 'MAX_ORDER_QUANTITY', value: 10_000, path: `${CONTRACTS}orders/order/index.ts` },
  { name: 'HTTP_SHUTDOWN_TIMEOUT_MS', value: 10_000, path: `${CORE}platform/process/env/env-schemas/index.ts` },
  { name: 'TEST_WAIT_MS', value: 10_000, path: TIMEOUTS },
  { name: 'MAX_ORDER_ITEMS', value: 50, path: `${CONTRACTS}orders/order/index.ts` },
  { name: 'DEFAULT_BATCH_SIZE', value: 50, path: WORKER_CONFIG },
  { name: 'LEVEL_ERROR', value: 50, path: `${CORE}testing/http/log-levels/index.ts` },
  { name: 'MAX_IDEMPOTENCY_KEY_LENGTH', value: 200, path: `${CONTRACTS}shared/pagination/index.ts` },
  { name: 'MAX_USER_NAME_LENGTH', value: 200, path: `${CONTRACTS}auth/index.ts` },
  { name: 'MAX_PRODUCT_NAME_LENGTH', value: 200, path: `${CONTRACTS}catalog/index.ts` },
  { name: 'OK', value: 200, path: STATUS, unit: HTTP_STATUS },
  { name: 'HEALTH_POLL_MS', value: 200, path: `${CORE}testing/http/wait-for-health/index.ts` },
  { name: 'DEFAULT_SLOW_QUERY_MS', value: 200, path: `${CORE}platform/process/env/env-schemas/index.ts` },
  { name: 'REDIS_COMMAND_TIMEOUT_MS', value: 200, path: REDIS_CLIENT },
  { name: 'REDIS_RECONNECT_STEP_MS', value: 200, path: REDIS_CLIENT },
  { name: 'TEST_STATEMENT_TIMEOUT_MS', value: 200, path: TIMEOUTS },
  { name: 'CREATED', value: 201, path: STATUS, unit: HTTP_STATUS },
  { name: 'NO_CONTENT', value: 204, path: STATUS, unit: HTTP_STATUS },
  { name: 'BAD_REQUEST', value: 400, path: STATUS, unit: HTTP_STATUS },
  { name: 'CLIENT_ERROR_MIN_STATUS', value: 400, path: STATUS },
  { name: 'MIN_ERROR_STATUS', value: 400, path: `${CONTRACTS}shared/problem/index.ts` },
  { name: 'UNAUTHORIZED', value: 401, path: STATUS, unit: HTTP_STATUS },
  { name: 'NOT_FOUND', value: 404, path: STATUS, unit: HTTP_STATUS },
  { name: 'CONFLICT', value: 409, path: STATUS, unit: HTTP_STATUS },
  { name: 'UNPROCESSABLE_ENTITY', value: 422, path: STATUS, unit: HTTP_STATUS },
  { name: 'TOO_MANY_REQUESTS', value: 429, path: STATUS, unit: HTTP_STATUS },
  { name: 'INTERNAL_SERVER_ERROR', value: 500, path: STATUS, unit: HTTP_STATUS },
  { name: 'SERVICE_UNAVAILABLE', value: 503, path: STATUS, unit: HTTP_STATUS },
  {
    name: 'DATABASE_UNAVAILABLE_RETRY_AFTER_SECONDS',
    value: 1,
    path: `${CORE}platform/http/errors/classify-error/index.ts`,
    aliases: /RETRY_AFTER/,
  },
  { name: 'SERVER_ERROR_MIN_STATUS', value: 500, path: STATUS },
  { name: 'MAX_CURSOR_LENGTH', value: 500, path: `${CONTRACTS}shared/pagination/index.ts` },
  { name: 'LAST_ERROR_MAX_LENGTH', value: 500, path: 'apps/worker/src/shared/describe-failure/index.ts' },
  { name: 'TIMEOUT_SLACK_MS', value: 500, path: TIMEOUTS },
  { name: 'MAX_ERROR_STATUS', value: 599, path: `${CONTRACTS}shared/problem/index.ts`, isDistinctive: true },
  { name: 'MS_PER_SECOND', value: 1_000, path: TIME },
  { name: 'MICROSECONDS_PER_MS', value: 1_000, path: `${CORE}modules/auth/services/password/index.test.ts` },
  { name: 'CLOCK_SLACK_MS', value: 1_000, path: TIMEOUTS },
  { name: 'DEFAULT_POLL_INTERVAL_MS', value: 1_000, path: WORKER_CONFIG },
  { name: 'CLEANUP_BATCH_SIZE', value: 1_000, path: 'apps/worker/src/outbox/store/delete-processed/index.ts' },
  { name: 'REDIS_CONNECT_TIMEOUT_MS', value: 1_000, path: REDIS_CLIENT },
  { name: 'CACHE_PING_TIMEOUT_MS', value: 750, path: `${CORE}platform/cache/ping-cache/index.ts` },
  { name: 'DATABASE_PING_TIMEOUT_MS', value: 1_500, path: `${CORE}platform/db/ping-database/index.ts` },
  { name: 'DATABASE_CONNECT_TIMEOUT_MS', value: 3_000, path: `${CORE}platform/db/create-prisma-client/index.ts` },
  { name: 'DATABASE_STATEMENT_TIMEOUT_MS', value: 4_000, path: `${CORE}platform/db/create-prisma-client/index.ts` },
  { name: 'TEST_SCALED_STATEMENT_TIMEOUT_MS', value: 1_000, path: TIMEOUTS },
  { name: 'DATABASE_TRANSACTION_TIMEOUT_MS', value: 5_000, path: `${CORE}platform/db/create-prisma-client/index.ts` },
  { name: 'CONNECT_TIMEOUT_PAST_MAX_WAIT_MS', value: 500, path: `${CORE}platform/db/create-prisma-client/index.ts` },
  {
    name: 'IDLE_IN_TRANSACTION_PAST_TIMEOUT_MS',
    value: 5_000,
    path: `${CORE}platform/db/create-prisma-client/index.ts`,
  },
  {
    name: 'DATABASE_KEEPALIVE_INITIAL_DELAY_MS',
    value: 10_000,
    path: `${CORE}platform/db/create-prisma-client/index.ts`,
  },
  { name: 'SECONDS_PER_HOUR', value: 3_600, path: TIME, isDistinctive: true },
  { name: 'SECONDS_PER_DAY', value: 86_400, path: TIME, isDistinctive: true },
  { name: 'MS_PER_DAY', value: 86_400_000, path: TIME, isDistinctive: true },
  { name: 'MS_PER_MINUTE', value: 60_000, path: TIME },
  { name: 'MS_PER_HOUR', value: 3_600_000, path: TIME, isDistinctive: true },
  { name: 'HOURS_PER_DAY', value: 24, path: TIME },
  { name: 'ACCESS_TOKEN_TTL_SECONDS', value: 900, path: 'apps/public-api/src/auth/access-token/index.ts' },
  { name: 'TEST_POLL_MS', value: 20, path: TIMEOUTS },
  {
    name: 'MAX_RATE_LIMIT_MAX',
    value: 1_000_000,
    path: `${CORE}platform/process/env/env-schemas/index.ts`,
    isDistinctive: true,
  },
  { name: 'DEFAULT_PAGE_LIMIT', value: 20, path: `${CONTRACTS}shared/pagination/index.ts` },
  { name: 'TEST_RACE_MS', value: 5_000, path: TIMEOUTS },
  { name: 'TEST_PROCESS_WAIT_MS', value: 15_000, path: TIMEOUTS },
  { name: 'TEST_CLI_TIMEOUT_MS', value: 20_000, path: TIMEOUTS },
  { name: 'TEST_TX_TIMEOUT_MS', value: 20_000, path: TIMEOUTS },
  { name: 'TEST_TIMEOUT_MS', value: 30_000, path: SHARED_VITEST_OPTIONS },
  { name: 'BATCH_TRANSACTION_TIMEOUT_MS', value: 30_000, path: PROCESS_BATCH },
  { name: 'HTTP_REQUEST_TIMEOUT_MS', value: 30_000, path: `${CORE}platform/http/app/create-http-app/index.ts` },
  { name: 'MAX_FAILURE_BACKOFF_MS', value: 30_000, path: 'apps/worker/src/outbox/processing/worker-loop/index.ts' },
  { name: 'DEFAULT_SHUTDOWN_TIMEOUT_MS', value: 35_000, path: WORKER_CONFIG },
  { name: 'HOOK_TIMEOUT_MS', value: 60_000, path: SHARED_VITEST_OPTIONS },
  { name: 'MAX_POLL_INTERVAL_MS', value: 60_000, path: WORKER_CONFIG },
  { name: 'MAX_SLOW_THRESHOLD_MS', value: 60_000, path: `${CORE}platform/process/env/env-schemas/index.ts` },
  { name: 'DEFAULT_MAX_ATTEMPTS', value: 10, path: WORKER_CONFIG },
  { name: 'TEST_MAX_ATTEMPTS', value: 5, path: BUILD_TEST_WORKER },
  { name: 'DEFAULT_OUTBOX_RETENTION_DAYS', value: 7, path: WORKER_CONFIG },
  { name: 'MAX_OUTBOX_RETENTION_DAYS', value: 365, path: WORKER_CONFIG },
  { name: 'RETRY_BASE_DELAY_SECONDS', value: 2, path: MARK_EVENT },
  { name: 'MAX_RETRY_DELAY_SECONDS', value: 600, path: MARK_EVENT },
  { name: 'TEST_LOCK_HOLD_LIMIT_MS', value: 60_000, path: TIMEOUTS },
  { name: 'BASE_DEFAULT_PORT', value: 3_000, path: `${CORE}testing/env/parse-base/index.ts` },
  { name: 'DEFAULT_PORT', value: 3_000, path: 'apps/public-api/src/config/index.ts' },
  { name: 'DEFAULT_PORT', value: 3_001, path: 'apps/private-api/src/config/index.ts' },
];

/** A named string or regex with the one file allowed to declare it; `value` is the literal as written. */
interface TextDeclaration {
  readonly path: string;
  readonly name: string;
  readonly value: string;
}

/** Known text concepts and their owners: neither the name nor the value may appear in a const anywhere else. */
const TEXT_CONCEPTS: readonly TextDeclaration[] = [
  { name: 'TOKEN_TYPE_BEARER', value: "'Bearer'", path: `${CONTRACTS}auth/index.ts` },
  { name: 'PASSWORD_NORMAL_FORM', value: "'NFC'", path: `${CONTRACTS}auth/index.ts` },
  { name: 'API_KEY_HEADER', value: "'x-api-key'", path: `${CONTRACTS}shared/headers/index.ts` },
  { name: 'ISO_TIMESTAMP', value: "'2026-12-09T10:00:00.000Z'", path: `${CONTRACTS}testing/iso-timestamp/index.ts` },
  {
    name: 'INVALID_ENV_HEADER',
    value: "'Invalid environment variables:'",
    path: `${CORE}platform/process/env/parse-env/index.ts`,
  },
  { name: 'SHUTTING_DOWN_MESSAGE', value: "'shutting down'", path: SHUTDOWN },
  { name: 'FORCED_EXIT_MESSAGE', value: "'forcing exit before shutdown completed'", path: SHUTDOWN },
  { name: 'CLOSE_FAILED_MESSAGE', value: "'failed to close server'", path: SHUTDOWN },
  { name: 'CACHE_DISCONNECT_FAILED_MESSAGE', value: "'failed to disconnect cache'", path: SHUTDOWN },
  { name: 'DATABASE_DISCONNECT_FAILED_MESSAGE', value: "'failed to disconnect database'", path: SHUTDOWN },
  {
    name: 'START_FAILED_MESSAGE',
    value: "'failed to start server'",
    path: `${CORE}platform/process/lifecycle/start-server/index.ts`,
  },
  {
    name: 'CACHE_UNAVAILABLE_MESSAGE',
    value: "'cache unavailable'",
    path: `${CORE}modules/catalog/cache/cache-unavailable/index.ts`,
  },
  { name: 'NON_ERROR_NAME', value: "'NonError'", path: `${CORE}platform/cache/loggable-error/index.ts` },
  {
    name: 'EXAMPLE_REQUEST_ID',
    value: "'00000000-0000-4000-8000-000000000000'",
    path: `${CORE}platform/http/openapi/problem-responses/index.ts`,
  },
  { name: 'FIXTURE_PASSWORD_HASH', value: "'fixture-password-hash'", path: `${CORE}testing/users/index.ts` },
  { name: 'IDEMPOTENCY_KEY', value: "'key-1'", path: ORDER_HELPERS },
  { name: 'ORDER_CREATED_AT_ISO', value: "'2026-12-01T10:00:00.000Z'", path: ORDER_HELPERS },
  { name: 'FAKE_DATABASE_URL', value: "'postgresql://u:p@127.0.0.1:5433/orders_test'", path: FAKE_URLS },
  { name: 'FAKE_REDIS_URL', value: "'redis://127.0.0.1:6380/0'", path: FAKE_URLS },
  { name: 'LOCAL_REDIS_URL', value: "'redis://localhost:6380/0'", path: FAKE_URLS },
  {
    name: 'UUID_V4',
    value: String.raw`/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/`,
    path: PROBLEM_HELPERS,
  },
  { name: 'STARTED_MESSAGE', value: "'worker started'", path: 'apps/worker/src/shared/service/index.ts' },
  { name: 'EVENT_FAILED_MESSAGE', value: "'outbox event failed'", path: PROCESS_BATCH },
  { name: 'EVENT_DEAD_MESSAGE', value: "'outbox event dead'", path: PROCESS_BATCH },
  {
    name: 'BATCH_FAILED_MESSAGE',
    value: "'outbox batch failed'",
    path: 'apps/worker/src/outbox/processing/worker-loop/index.ts',
  },
  { name: 'TEST_JWT_SECRET', value: "'test-secret-test-secret-test-secret-0123456789'", path: BUILD_TEST_APP },
  { name: 'OTHER_SECRET', value: "'another-secret-another-secret-another-0123456789'", path: BUILD_TEST_APP },
  {
    name: 'VALIDATION_FAILED_DETAIL',
    value: "'Request validation failed'",
    path: `${CORE}platform/http/errors/request-validation-error/index.ts`,
  },
  {
    name: 'PROBLEM_CONTENT_TYPE',
    value: "'application/problem+json'",
    path: `${CORE}platform/http/errors/problem/index.ts`,
  },
  { name: 'PROBLEM_JSON', value: String.raw`/^application\/problem\+json/`, path: PROBLEM_HELPERS },
  { name: 'JSON_CONTENT', value: String.raw`/^application\/json/`, path: PROBLEM_HELPERS },
  {
    name: 'JSON_CONTENT_TYPE',
    value: "'application/json'",
    path: `${CORE}platform/http/openapi/build-document/index.ts`,
  },
  { name: 'DATABASE_UNAVAILABLE_DETAIL', value: "'Database unavailable'", path: CLASSIFY_ERROR },
  {
    name: 'SERVICE_UNAVAILABLE_CODE',
    value: "'SERVICE_UNAVAILABLE'",
    path: `${CORE}platform/http/errors/problem-code/index.ts`,
  },
  {
    name: 'RATE_LIMITED_DETAIL',
    value: "'Rate limit exceeded'",
    path: `${CORE}platform/http/errors/rate-limited-error/index.ts`,
  },
  {
    name: 'RATE_LIMIT_KEY_PREFIX',
    value: "'orders:rate-limit:'",
    path: `${CORE}platform/http/app/rate-limit-store/index.ts`,
  },
  { name: 'GLOBAL_BUCKET', value: "'global'", path: `${CORE}platform/http/app/rate-limit/index.ts` },
  {
    name: 'RATE_LIMIT_UNAVAILABLE_MESSAGE',
    value: "'rate limit unavailable, serving without a limit'",
    path: `${CORE}platform/http/app/rate-limit/index.ts`,
  },
  { name: 'TEST_PASSWORD', value: "'correct horse battery'", path: 'apps/public-api/src/testing/auth/index.ts' },
];

/** Config options a test sets: their values come from a named source (rule f). */
const CONFIG_KEYS = [
  'commandTimeout',
  'connectTimeout',
  'batchSize',
  'maxAttempts',
  'pollIntervalMs',
  'timeout',
  'transactionMaxWaitMs',
  'shutdownTimeoutMs',
] as const;
/** `option: <number literal>` not followed by an operator: `5 * STEP_MS` names its unit and passes. */
const INLINE_CONFIG_NUMBER = new RegExp(
  String.raw`\b(${CONFIG_KEYS.join('|')})\s*:\s*(${NUMERIC_EXPRESSION})\s*(?=[,}\n])`,
  'g',
);

/** Wire names a test imports, never writes (rule g): each pattern matches the whole literal. */
const WIRE_LITERALS: readonly { readonly concept: string; readonly pattern: RegExp }[] = [
  { concept: 'API_KEY_HEADER', pattern: /(['"`])x-api-key\1/g },
  { concept: 'TOKEN_TYPE_BEARER', pattern: /(['"`])Bearer(?: [^'"`\n]*)?\1/g },
  { concept: 'JSON_CONTENT_TYPE', pattern: /(['"`])application\/json\1/g },
  { concept: 'PROBLEM_CONTENT_TYPE', pattern: /(['"`])application\/problem\+json\1/g },
  { concept: 'JSON_CONTENT', pattern: /\/\^application\\\/json\//g },
  { concept: 'PROBLEM_JSON', pattern: /\/\^application\\\/problem\\\+json\//g },
];

function tsFilesUnder(dir: string): string[] {
  return readdirSync(`${REPO_ROOT}${dir}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) {
      return SKIPPED_DIRS.has(entry.name) ? [] : tsFilesUnder(`${path}/`);
    }
    return path.endsWith('.ts') ? [path] : [];
  });
}

// This core test scans the whole repo on purpose: a copy and its original may live in different packages.
/** `<root>/<package>/<suffix>` for every package and app that has it. */
function packagePaths(suffix: string): string[] {
  return SCANNED_SOURCE_ROOTS.flatMap((root) =>
    readdirSync(`${REPO_ROOT}${root}`, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${root}/${entry.name}/${suffix}`)
      .filter((path) => existsSync(`${REPO_ROOT}${path}`)),
  );
}

function scannedPaths(): string[] {
  const prismaFiles = readdirSync(`${REPO_ROOT}${PRISMA_DIR}`).filter((name) => name.endsWith('.ts'));
  return [
    ...packagePaths('src/').flatMap(tsFilesUnder),
    ...prismaFiles.map((name) => `${PRISMA_DIR}${name}`),
    ...packagePaths(VITEST_CONFIG),
    SHARED_VITEST_OPTIONS,
  ];
}

/** Value of a `+ - * /` expression of number literals (already matched by NUMERIC_EXPRESSION), `*` and `/` first. */
function evaluate(expression: string): number {
  const compact = expression.replaceAll(/[\s_n]/g, '');
  return compact.split(/(?<=\d)(?=[-+])/).reduce((sum, term) => sum + evaluateProduct(term), 0);
}

function evaluateProduct(term: string): number {
  const [first = '', ...factors] = term.split(/(?=[*/])/);
  return factors.reduce(
    (product, factor) =>
      factor.startsWith('*') ? product * Number(factor.slice(1)) : product / Number(factor.slice(1)),
    Number(first),
  );
}

function declarationsIn(files: readonly RepositoryFile[]): Declaration[] {
  return files.flatMap((file) =>
    [...file.text.matchAll(NUMERIC_CONST)].map(([, name, expression]) => ({
      path: file.path,
      name: String(name),
      value: evaluate(String(expression)),
    })),
  );
}

/** Rule (a): `NAME = value` → files declaring it, for every pair found in more than one file. */
function duplicateDeclarations(files: readonly RepositoryFile[]): Record<string, string[]> {
  const filesByDeclaration = new Map<string, Set<string>>();
  for (const { path, name, value } of declarationsIn(files)) {
    const key = `${name} = ${String(value)}`;
    filesByDeclaration.set(key, (filesByDeclaration.get(key) ?? new Set()).add(path));
  }
  const duplicates = [...filesByDeclaration].filter(
    ([key, paths]) => paths.size > 1 && !ALLOWED_DUPLICATES.includes(key),
  );
  return Object.fromEntries(duplicates.map(([key, paths]) => [key, [...paths].toSorted()]));
}

function describeDeclaration({ path, name, value }: Declaration): string {
  return `${path}: ${name} = ${String(value)}`;
}

function isSameDeclaration(a: Declaration, b: Declaration): boolean {
  return a.name === b.name && a.value === b.value && a.path === b.path;
}

/** The unit a name ends in (`WAIT_MS` → `MS`), if its last segment is one. */
function unitOfName(name: string): string | undefined {
  const suffix = name.slice(name.lastIndexOf('_') + 1);
  return UNIT_SUFFIXES.has(suffix) ? suffix : undefined;
}

function isSameUnit(declaration: Declaration, concept: Concept): boolean {
  const unit = unitOfName(declaration.name);
  return unit !== undefined && unit === (concept.unit ?? unitOfName(concept.name));
}

function isValueCopy(declaration: Declaration, concept: Concept): boolean {
  return concept.value === declaration.value && (concept.isDistinctive === true || isSameUnit(declaration, concept));
}

function isCopyOf(declaration: Declaration, concept: Concept): boolean {
  const isNameCopy = concept.name === declaration.name || concept.aliases?.test(declaration.name) === true;
  return isNameCopy || isValueCopy(declaration, concept);
}

/** Declarations that copy a known concept (by name, alias, or value in its unit) and are no concept themselves. */
function conceptCopies(files: readonly RepositoryFile[], concepts: readonly Concept[]): string[] {
  const copies = declarationsIn(files).filter(
    (declaration) =>
      concepts.some((concept) => isCopyOf(declaration, concept)) &&
      !concepts.some((concept) => isSameDeclaration(concept, declaration)),
  );
  return copies.map(describeDeclaration);
}

/** Rule (b): copies of a known concept, then concepts their owner does not declare. */
function registryViolations(files: readonly RepositoryFile[], concepts: readonly Concept[]): string[] {
  const declarations = declarationsIn(files);
  const missing = concepts.filter(
    (concept) => !declarations.some((declaration) => isSameDeclaration(concept, declaration)),
  );
  return [
    ...conceptCopies(files, concepts),
    ...missing.map((concept) => `${describeDeclaration(concept)} (registered, not declared)`),
  ];
}

/** Rule (c): `path: option` for every option of a vitest config written as a number literal. */
function inlineNumericOptions(files: readonly RepositoryFile[]): string[] {
  return files.flatMap((file) =>
    [...file.text.matchAll(INLINE_NUMERIC_OPTION)].map(([, option]) => `${file.path}: ${String(option)}`),
  );
}

/** Every `const NAME = <string or regex literal>`, with the literal as written (`'x'` and `"x"` read the same). */
function textDeclarationsIn(files: readonly RepositoryFile[]): TextDeclaration[] {
  return files.flatMap((file) =>
    [...file.text.matchAll(TEXT_CONST)].map(([, name, literal]) => ({
      path: file.path,
      name: String(name),
      value: String(literal).replace(/^(["`])(.*)\1$/, "'$2'"),
    })),
  );
}

/** Rule (d): `NAME = literal` → files declaring it, for every pair found in more than one file. */
function duplicateTextDeclarations(files: readonly RepositoryFile[]): Record<string, string[]> {
  const filesByDeclaration = new Map<string, Set<string>>();
  for (const { path, name, value } of textDeclarationsIn(files)) {
    const key = `${name} = ${value}`;
    if (!(key in ALLOWED_TEXT_DUPLICATES)) {
      filesByDeclaration.set(key, (filesByDeclaration.get(key) ?? new Set()).add(path));
    }
  }
  const duplicates = [...filesByDeclaration].filter(([, paths]) => paths.size > 1);
  return Object.fromEntries(duplicates.map(([key, paths]) => [key, [...paths].toSorted()]));
}

function isSameText(a: TextDeclaration, b: TextDeclaration): boolean {
  return a.name === b.name && a.value === b.value && a.path === b.path;
}

/** Rule (e): consts that carry a text concept's name or value and are not that concept, then concepts not declared. */
function textRegistryViolations(files: readonly RepositoryFile[], concepts: readonly TextDeclaration[]): string[] {
  const declarations = textDeclarationsIn(files);
  const copies = declarations.filter(
    (declaration) =>
      concepts.some((concept) => concept.name === declaration.name || concept.value === declaration.value) &&
      !concepts.some((concept) => isSameText(concept, declaration)),
  );
  const missing = concepts.filter((concept) => !declarations.some((declaration) => isSameText(concept, declaration)));
  return [
    ...copies.map(({ path, name, value }) => `${path}: ${name} = ${value}`),
    ...missing.map(({ path, name, value }) => `${path}: ${name} = ${value} (registered, not declared)`),
  ];
}

function isTestCode(file: RepositoryFile): boolean {
  return TEST_CODE.test(file.path) && file.path !== GUARD_FILE;
}

/** Every `path: option` of test code that writes a CONFIG_KEYS option as a number literal, once per pair. */
function configLiteralSites(files: readonly RepositoryFile[]): string[] {
  const sites = files
    .filter(isTestCode)
    .flatMap((file) =>
      [...file.text.matchAll(INLINE_CONFIG_NUMBER)].map(([, option = '']) => `${file.path}: ${option}`),
    );
  return [...new Set(sites)];
}

/** Rule (f): config literal sites the allow-list does not name, then allow-list entries no literal needs any more. */
function inlineConfigLiterals(files: readonly RepositoryFile[], allowed: Readonly<Record<string, string>>): string[] {
  const sites = configLiteralSites(files);
  const stale = Object.keys(allowed).filter((site) => !sites.includes(site));
  return [...sites.filter((site) => !(site in allowed)), ...stale.map((site) => `${site} (allowed, no literal left)`)];
}

/** Every `path: literal` of a wire name written as a literal in test code, with the concept to use instead. */
function wireLiteralSites(files: readonly RepositoryFile[]): { readonly site: string; readonly concept: string }[] {
  return files
    .filter(isTestCode)
    .flatMap((file) =>
      WIRE_LITERALS.flatMap(({ concept, pattern }) =>
        [...file.text.matchAll(pattern)].map(([literal]) => ({ site: `${file.path}: ${literal}`, concept })),
      ),
    );
}

/** Rule (g): wire literals the allow-list does not name, then allow-list entries no literal needs any more. */
function wireLiterals(files: readonly RepositoryFile[], allowed: Readonly<Record<string, string>>): string[] {
  const sites = wireLiteralSites(files);
  const stale = Object.keys(allowed).filter((site) => !sites.some((found) => found.site === site));
  return [
    ...sites.filter(({ site }) => !(site in allowed)).map(({ site, concept }) => `${site} (use ${concept})`),
    ...stale.map((site) => `${site} (allowed, no literal left)`),
  ];
}

function readSources(paths: readonly string[]): RepositoryFile[] {
  return paths.map((path) => ({ path, text: readFileSync(`${REPO_ROOT}${path}`, 'utf8') }));
}

describe('one named source per number (scanner)', () => {
  it('reports a name and value declared in two files, whatever the digit grouping and export', () => {
    const files = [
      { path: 'a.ts', text: 'export const LIMIT = 10_000;\nconst OTHER = 1;' },
      { path: 'b.ts', text: '  const LIMIT = 10000;\nconst OTHER = 2;' },
    ];

    expect(duplicateDeclarations(files)).toEqual({ 'LIMIT = 10000': ['a.ts', 'b.ts'] });
  });

  it('ignores one name with two values, two names with one value and a repeat inside one file', () => {
    const files = [
      { path: 'a.ts', text: 'const WAIT_MS = 10;\nconst POLL_MS = 20;\nconst POLL_MS = 20;' },
      { path: 'b.ts', text: 'const WAIT_MS = 15;\nconst STEP_MS = 20;' },
    ];

    expect(duplicateDeclarations(files)).toEqual({});
  });

  it('reads typed consts, `as const`, a missing semicolon, a trailing comment and expressions of literals', () => {
    const text = [
      'export const TYPED: number = 5;',
      'const NARROWED = 6 as const;',
      'const BARE = 7',
      'const COMMENTED = 8 // why',
      'const DAY_MS = 24 * 60 * 60 * 1_000;',
      'const MIXED = 2 + 3 * 4 - 10 / 5;',
      'const NEGATIVE = -1;',
    ].join('\n');

    expect(declarationsIn([{ path: 'a.ts', text }])).toEqual([
      { path: 'a.ts', name: 'TYPED', value: 5 },
      { path: 'a.ts', name: 'NARROWED', value: 6 },
      { path: 'a.ts', name: 'BARE', value: 7 },
      { path: 'a.ts', name: 'COMMENTED', value: 8 },
      { path: 'a.ts', name: 'DAY_MS', value: 86_400_000 },
      { path: 'a.ts', name: 'MIXED', value: 12 },
      { path: 'a.ts', name: 'NEGATIVE', value: -1 },
    ]);
  });

  it('skips consts that are not pure number literals: names, calls, strings, objects', () => {
    const text = [
      'const DERIVED = 2 * BASE_MS;',
      'const CALLED = Number(5);',
      "const TEXT = '5';",
      'const SHAPE = { limit: 5 };',
      'const TRAILING = 5 + x;',
      'let MUTABLE = 5;',
    ].join('\n');

    expect(declarationsIn([{ path: 'a.ts', text }])).toEqual([]);
  });

  it('reports the same product of literals written in two files under one name', () => {
    const files = [
      { path: 'a.ts', text: 'const DAY_MS = 24 * 60 * 60 * 1000;' },
      { path: 'b.ts', text: 'const DAY_MS = 86_400_000;' },
    ];

    expect(duplicateDeclarations(files)).toEqual({ 'DAY_MS = 86400000': ['a.ts', 'b.ts'] });
  });
});

describe('one named source per number (registry of known concepts)', () => {
  const concepts: readonly Concept[] = [
    { name: 'MAX_ITEMS', value: 50, path: 'limits.ts' },
    { name: 'BATCH_SIZE', value: 50, path: 'worker.ts' },
    { name: 'VERSION', value: 1, path: 'events.ts', aliases: /VERSION$/ },
  ];

  it('accepts every concept in its owner, a value shared by two registered concepts and unrelated numbers', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 50;' },
      { path: 'worker.ts', text: 'const BATCH_SIZE = 5 * 10;\nconst RETRIES = 3;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
      { path: 'other.ts', text: 'const FIRST_ID = 1;\nconst PAGE = 20;' },
    ];

    expect(registryViolations(files, concepts)).toEqual([]);
  });

  it('reports a concept value under another name, and a concept name outside its owner', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 50;' },
      { path: 'worker.ts', text: 'const BATCH_SIZE = 50;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
      { path: 'route.test.ts', text: 'const ORDER_ITEMS: number = 50 as const' },
      { path: 'decode.ts', text: 'const VERSION = 1;' },
    ];

    expect(registryViolations(files, concepts)).toEqual(['route.test.ts: ORDER_ITEMS = 50', 'decode.ts: VERSION = 1']);
  });

  it('guards a 0 or 1 concept by name only: another name with value 1 is not a copy', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 50;' },
      { path: 'worker.ts', text: 'const BATCH_SIZE = 50;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
      { path: 'exit.ts', text: 'export const EXIT_FAILURE = 1;' },
    ];

    expect(registryViolations(files, concepts)).toEqual([]);
  });

  it('reports a 0 or 1 concept under a name its aliases match, whatever the value', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 50;' },
      { path: 'worker.ts', text: 'const BATCH_SIZE = 50;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
      { path: 'decode.ts', text: 'const SUPPORTED_EVENT_VERSION = 1;\nconst LEGACY_VERSION = 2;' },
    ];

    expect(registryViolations(files, concepts)).toEqual([
      'decode.ts: SUPPORTED_EVENT_VERSION = 1',
      'decode.ts: LEGACY_VERSION = 2',
    ]);
  });

  it('matches a value only in the unit of the concept, unless the value is distinctive', () => {
    const unitConcepts: readonly Concept[] = [
      { name: 'TEST_WAIT_MS', value: 10_000, path: 'timeouts.ts' },
      { name: 'NOT_FOUND', value: 404, path: 'status.ts', unit: HTTP_STATUS },
      { name: 'INT4_MAX', value: 2_147_483_647, path: 'limits.ts', isDistinctive: true },
    ];
    const text = [
      'const LOOP_WAIT_MS = 10_000;',
      'const BIG_QUANTITY = 10_000;',
      'const EXPECTED_STATUS = 404;',
      'const MISSING_ROUTE_MS = 404;',
      'const TOO_BIG = 2_147_483_647;',
    ].join('\n');

    expect(conceptCopies([{ path: 'a.test.ts', text }], unitConcepts)).toEqual([
      'a.test.ts: LOOP_WAIT_MS = 10000',
      'a.test.ts: EXPECTED_STATUS = 404',
      'a.test.ts: TOO_BIG = 2147483647',
    ]);
  });

  it('reports a registered concept its owner no longer declares, or declares with another value', () => {
    const files = [
      { path: 'limits.ts', text: 'export const MAX_ITEMS = 60;' },
      { path: 'worker.ts', text: 'const OTHER = 2;' },
      { path: 'events.ts', text: 'export const VERSION = 1;' },
    ];

    expect(registryViolations(files, concepts)).toEqual([
      'limits.ts: MAX_ITEMS = 60',
      'limits.ts: MAX_ITEMS = 50 (registered, not declared)',
      'worker.ts: BATCH_SIZE = 50 (registered, not declared)',
    ]);
  });
});

describe('one named source per number (vitest configs)', () => {
  it('reports an option written as a number literal', () => {
    const text = 'export default defineConfig({\n  test: {\n    testTimeout: 30_000,\n    hookTimeout: -1,\n  },\n});';

    expect(inlineNumericOptions([{ path: 'vitest.config.ts', text }])).toEqual([
      'vitest.config.ts: testTimeout',
      'vitest.config.ts: hookTimeout',
    ]);
  });

  it('accepts options taken from the shared object and non-numeric options', () => {
    const text =
      "test: {\n    include: ['src/**/*.test.ts'],\n    fileParallelism: false,\n    ...sharedTestOptions,\n  },";

    expect(inlineNumericOptions([{ path: 'vitest.config.ts', text }])).toEqual([]);
  });
});

describe('one named source per text (scanner)', () => {
  it("reads string and regex consts, any quote (read as '), `as const`, a missing semicolon and a trailing comment", () => {
    const text = [
      "export const A: string = 'a';",
      'const B = "b" as const;',
      'const C = `c`',
      'const D = /^d\\/e$/i; // why',
      'const E = `e${x}`;',
      "const F = 'f' + x;",
      "const G = ['g'];",
    ].join('\n');

    expect(textDeclarationsIn([{ path: 'a.ts', text }])).toEqual([
      { path: 'a.ts', name: 'A', value: "'a'" },
      { path: 'a.ts', name: 'B', value: "'b'" },
      { path: 'a.ts', name: 'C', value: "'c'" },
      { path: 'a.ts', name: 'D', value: '/^d\\/e$/i' },
    ]);
  });

  it('reports a name and value declared in two files and lets two names of one value, or one name of two values, pass', () => {
    const files = [
      {
        path: 'a.ts',
        text: "export const HEADER = 'x-api-key';\nconst JSON_TYPE = /^application\\/json/;\nconst ONE = 'v';",
      },
      {
        path: 'b.test.ts',
        text: "const HEADER = \"x-api-key\";\nconst JSON_TYPE = /^application\\/json/;\nconst TWO = 'v';\nconst ONE = 'w';",
      },
    ];

    expect(duplicateTextDeclarations(files)).toEqual({
      "HEADER = 'x-api-key'": ['a.ts', 'b.test.ts'],
      'JSON_TYPE = /^application\\/json/': ['a.ts', 'b.test.ts'],
    });
  });

  it('reports a text concept under another name or outside its owner, and a concept its owner no longer declares', () => {
    const concepts: readonly TextDeclaration[] = [
      { name: 'API_KEY_HEADER', value: "'x-api-key'", path: 'headers.ts' },
      { name: 'TOKEN_TYPE', value: "'Bearer'", path: 'auth.ts' },
    ];
    const files = [
      { path: 'headers.ts', text: "export const API_KEY_HEADER = 'x-api-key';" },
      {
        path: 'route.test.ts',
        text: "const HEADER = 'x-api-key';\nconst API_KEY_HEADER = 'X-Api-Key';\nconst OTHER = 'x';",
      },
    ];

    expect(textRegistryViolations(files, concepts)).toEqual([
      "route.test.ts: HEADER = 'x-api-key'",
      "route.test.ts: API_KEY_HEADER = 'X-Api-Key'",
      "auth.ts: TOKEN_TYPE = 'Bearer' (registered, not declared)",
    ]);
  });
});

describe('one named source per number (config options in tests)', () => {
  it('reports every config option of test code written as a number literal, once per file and option', () => {
    const text =
      'run({ batchSize: 50, maxAttempts: 2 });\nrun({ batchSize: 3 });\nexpect(options).toMatchObject({\n  commandTimeout: 2_00,\n});';

    expect(inlineConfigLiterals([{ path: 'apps/w/src/a.test.ts', text }], {})).toEqual([
      'apps/w/src/a.test.ts: batchSize',
      'apps/w/src/a.test.ts: maxAttempts',
      'apps/w/src/a.test.ts: commandTimeout',
    ]);
  });

  it('accepts names and expressions of names, other options, production code and allowed sites', () => {
    const files = [
      {
        path: 'apps/w/src/a.test.ts',
        text: 'run({ batchSize: DEFAULT_BATCH_SIZE, delay: 5 * STEP_MS, limit: 50 });\nrun({ maxAttempts: 2 });',
      },
      { path: 'apps/w/src/config/index.ts', text: 'const settings = { batchSize: 50 };' },
    ];

    expect(
      inlineConfigLiterals(files, { 'apps/w/src/a.test.ts: maxAttempts': 'the case is about 2 attempts' }),
    ).toEqual([]);
  });

  it('reads test helpers under testing/ and reports an allowed site that no longer needs its entry', () => {
    const file = { path: 'apps/w/src/testing/helper/index.ts', text: 'const settings = { pollIntervalMs: 20 };' };

    expect(inlineConfigLiterals([file], { 'apps/w/src/b.test.ts: batchSize': 'stale' })).toEqual([
      'apps/w/src/testing/helper/index.ts: pollIntervalMs',
      'apps/w/src/b.test.ts: batchSize (allowed, no literal left)',
    ]);
  });
});

describe('one named source per text (wire names in tests)', () => {
  it('reports wire names and media types written as whole literals in test code, not elsewhere', () => {
    const files = [
      {
        path: 'apps/w/src/a.test.ts',
        text: "inject({ headers: { 'x-api-key': KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' } });",
      },
      {
        path: 'apps/w/src/testing/h/index.ts',
        text: 'const header = "x-api-key";\nexpect(type).toMatch(/^application\\/problem\\+json/);\nconst scheme = \'Bearer\';',
      },
      { path: 'apps/w/src/auth/index.ts', text: "const HEADER = 'x-api-key';" },
      {
        path: 'apps/w/src/b.test.ts',
        text: "it('parses application/json bodies with a Bearer token', () => { headers({ [API_KEY_HEADER]: 1, 'x-api-keys': 2 }); });",
      },
    ];

    expect(wireLiterals(files, {})).toEqual([
      "apps/w/src/a.test.ts: 'x-api-key' (use API_KEY_HEADER)",
      'apps/w/src/a.test.ts: `Bearer ${token}` (use TOKEN_TYPE_BEARER)',
      "apps/w/src/a.test.ts: 'application/json' (use JSON_CONTENT_TYPE)",
      'apps/w/src/testing/h/index.ts: "x-api-key" (use API_KEY_HEADER)',
      "apps/w/src/testing/h/index.ts: 'Bearer' (use TOKEN_TYPE_BEARER)",
      'apps/w/src/testing/h/index.ts: /^application\\/problem\\+json/ (use PROBLEM_JSON)',
    ]);
  });

  it('skips an allowed literal in its file only, and reports an allowed one that is gone', () => {
    const files = [
      { path: 'apps/w/src/a.test.ts', text: "const bad = 'Bearer  token';" },
      { path: 'apps/w/src/b.test.ts', text: "const bad = 'Bearer  token';" },
    ];
    const allowed = {
      "apps/w/src/a.test.ts: 'Bearer  token'": 'malformed input',
      "apps/w/src/c.test.ts: 'x-api-key'": 'gone',
    };

    expect(wireLiterals(files, allowed)).toEqual([
      "apps/w/src/b.test.ts: 'Bearer  token' (use TOKEN_TYPE_BEARER)",
      "apps/w/src/c.test.ts: 'x-api-key' (allowed, no literal left)",
    ]);
  });

  it('names wire concepts that TEXT_CONCEPTS registers', () => {
    expect(WIRE_LITERALS.filter(({ concept }) => !TEXT_CONCEPTS.some((text) => text.name === concept))).toEqual([]);
  });
});

describe('one named source per number (repository)', () => {
  const paths = scannedPaths();
  const files = readSources(paths);

  it('scans the sources of every package and app and the prisma folder', () => {
    expect(paths).toEqual(
      expect.arrayContaining([
        'packages/contracts/src/shared/limits/index.ts',
        'packages/core/src/platform/process/lifecycle/exit-codes/index.ts',
        'apps/public-api/src/auth/access-token/index.ts',
        'apps/private-api/src/config/index.ts',
        'apps/worker/src/config/index.ts',
        'packages/core/prisma/schema.test.ts',
      ]),
    );
  });

  it('also scans every vitest config and the shared vitest options', () => {
    expect(paths).toEqual(
      expect.arrayContaining([
        'packages/contracts/vitest.config.ts',
        'packages/core/vitest.config.ts',
        'apps/public-api/vitest.config.ts',
        'apps/private-api/vitest.config.ts',
        'apps/worker/vitest.config.ts',
        SHARED_VITEST_OPTIONS,
      ]),
    );
  });

  it('declares no `const NAME = <number>` in more than one file', () => {
    expect(duplicateDeclarations(files)).toEqual({});
  });

  it('declares every known concept only in its owner, and its value under no unregistered name', () => {
    expect(registryViolations(files, CONCEPTS), REGISTRY_HINT).toEqual([]);
  });

  it('the registry reports SUPPORTED_EVENT_VERSION = 1 in the worker as a copy of EVENT_VERSION', () => {
    const copy = { path: 'apps/worker/src/events/decode-event/index.ts', text: 'const SUPPORTED_EVENT_VERSION = 1;' };

    expect(conceptCopies([copy], CONCEPTS)).toEqual([
      'apps/worker/src/events/decode-event/index.ts: SUPPORTED_EVENT_VERSION = 1',
    ]);
  });

  it('the registry lets PRICE_MINOR = 1000 pass and reports LOOP_WAIT_MS = 10_000 as a copy of a 10 s timeout', () => {
    const file = { path: 'a.test.ts', text: 'const PRICE_MINOR = 1000;\nconst LOOP_WAIT_MS = 10_000;' };

    expect(conceptCopies([file], CONCEPTS)).toEqual(['a.test.ts: LOOP_WAIT_MS = 10000']);
  });

  it('writes no vitest option as a number literal: every config takes them from the shared options', () => {
    expect(inlineNumericOptions(readSources(packagePaths(VITEST_CONFIG)))).toEqual([]);
  });

  it('declares no string or regex const with the same name and value in more than one file', () => {
    expect(duplicateTextDeclarations(files)).toEqual({});
  });

  it('declares every known text concept only in its owner, and its value under no other name', () => {
    expect(textRegistryViolations(files, TEXT_CONCEPTS), 'a copy of a known text: import the owner').toEqual([]);
  });

  it('writes no config option of a test as a number literal outside the allow-list, and keeps no stale entry', () => {
    expect(
      inlineConfigLiterals(files, ALLOWED_CONFIG_LITERALS),
      'import or name the value, or allow the site with a reason',
    ).toEqual([]);
  });

  it('writes no wire name as a literal in test code outside the allow-list', () => {
    expect(wireLiterals(files, ALLOWED_WIRE_LITERALS), 'import the name from @orders/contracts').toEqual([]);
  });

  it('keeps no allowed text duplicate that is no longer declared twice', () => {
    const declared = textDeclarationsIn(files).map(({ name, value }) => `${name} = ${value}`);

    expect(
      Object.keys(ALLOWED_TEXT_DUPLICATES).filter((key) => declared.filter((entry) => entry === key).length < 2),
    ).toEqual([]);
  });
});
