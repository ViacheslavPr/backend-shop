// Entry for processes without an HTTP server (e.g. the worker): re-exports only what loads no Fastify at runtime.
export { ConfigError } from './platform/process/env/config-error/index.ts';
export {
  DEFAULT_SLOW_QUERY_MS,
  DEFAULT_SLOW_REDIS_MS,
  HTTP_SHUTDOWN_TIMEOUT_MS,
  boundedIntegerSchema,
  processEnvShape,
} from './platform/process/env/env-schemas/index.ts';
export { parseEnv } from './platform/process/env/parse-env/index.ts';
export { EXIT_FAILURE, EXIT_SUCCESS } from './platform/process/lifecycle/exit-codes/index.ts';
export { buildShutdownDeps } from './platform/process/lifecycle/shutdown-deps/index.ts';
export { createShutdownHandler } from './platform/process/lifecycle/shutdown/index.ts';
export { handleShutdownSignals, loadConfigOrExit } from './platform/process/lifecycle/start-server/index.ts';
export type { ProcessConfig, ShutdownDeps } from './platform/process/types.ts';
