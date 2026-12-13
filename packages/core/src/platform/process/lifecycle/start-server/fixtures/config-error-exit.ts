// Spawned by start-server/index.test.ts: a config load that throws a ConfigError of MESSAGE_LINES_ENV numbered lines,
// so the message is larger than a pipe buffer and an asynchronous write would still be in flight at process.exit.
import { ConfigError } from '../../../env/config-error/index.ts';
import { loadConfigOrExit } from '../index.ts';
import { MESSAGE_LINES_ENV, numberedMessage } from './numbered-message.ts';

const lines = Number(process.env[MESSAGE_LINES_ENV]);
loadConfigOrExit(() => {
  throw new ConfigError(numberedMessage(lines));
});
