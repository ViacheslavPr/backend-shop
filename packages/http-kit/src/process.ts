// Entry for processes without an HTTP server (e.g. the worker): re-exports only what loads no Fastify at runtime.
export { ConfigError } from './config/config-error.ts';
export { boundedIntegerSchema, processEnvShape } from './config/env-schemas.ts';
export { parseEnv } from './config/parse-env.ts';
export { buildShutdownDeps } from './server/shutdown-deps.ts';
export { createShutdownHandler } from './server/shutdown.ts';
export { handleShutdownSignals, loadConfigOrExit } from './server/start-server.ts';
export type { ProcessConfig, ShutdownDeps } from './types.ts';
