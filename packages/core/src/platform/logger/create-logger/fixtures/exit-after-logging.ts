// Spawned by create-logger/index.test.ts: logs LOG_LINES_ENV numbered lines through createLogger's default destination, then
// exits at once, the way listenOrExit and the shutdown handler do. The libuv threadpool (one thread, UV_THREADPOOL_SIZE
// from the test) is kept busy first, as on a loaded machine: an asynchronous write would wait behind it and be
// overtaken by the exit handler's synchronous flush.
import { pbkdf2 } from 'node:crypto';
import { EXIT_FAILURE } from '../../../process/lifecycle/exit-codes/index.ts';
import { createLogger } from '../index.ts';
import { LOG_LINES_ENV } from './log-lines-env.ts';

const BUSY_ITERATIONS = 2_000_000;
pbkdf2('busy', 'salt', BUSY_ITERATIONS, 64, 'sha512', () => undefined);

const lines = Number(process.env[LOG_LINES_ENV]);
const logger = createLogger({ service: 'exit-after-logging' });
for (let line = 1; line <= lines; line += 1) {
  logger.info({ line }, 'numbered');
}
process.exit(EXIT_FAILURE);
