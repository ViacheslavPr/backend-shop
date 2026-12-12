// Entry for processes without an HTTP server (e.g. the worker): re-exports only what loads no Fastify at runtime.
export { ConfigError } from './platform/process/env/config-error.ts';
export { boundedIntegerSchema, processEnvShape } from './platform/process/env/env-schemas.ts';
export { parseEnv } from './platform/process/env/parse-env.ts';
export { buildShutdownDeps } from './platform/process/lifecycle/shutdown-deps.ts';
export { createShutdownHandler } from './platform/process/lifecycle/shutdown.ts';
export { handleShutdownSignals, loadConfigOrExit } from './platform/process/lifecycle/start-server.ts';
export type { ProcessConfig, ShutdownDeps } from './platform/process/types.ts';
