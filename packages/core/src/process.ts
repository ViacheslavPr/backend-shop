// Entry for processes without an HTTP server (e.g. the worker): re-exports only what loads no Fastify at runtime.
export { ConfigError } from './platform/process/env/config-error/index.ts';
export { HTTP_SHUTDOWN_TIMEOUT_MS, boundedIntegerSchema, processEnvShape } from './platform/process/env/env-schemas/index.ts';
export { INVALID_ENV_HEADER, parseEnv } from './platform/process/env/parse-env/index.ts';
export { EXIT_FAILURE, EXIT_SUCCESS } from './platform/process/lifecycle/exit-codes/index.ts';
export { buildShutdownDeps } from './platform/process/lifecycle/shutdown-deps/index.ts';
export { FORCED_EXIT_MESSAGE, SHUTTING_DOWN_MESSAGE, createShutdownHandler } from './platform/process/lifecycle/shutdown/index.ts';
export { handleShutdownSignals, loadConfigOrExit } from './platform/process/lifecycle/start-server/index.ts';
export type { ProcessConfig, ShutdownDeps } from './platform/process/types.ts';
