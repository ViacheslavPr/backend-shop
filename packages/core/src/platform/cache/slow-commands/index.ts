import { tracingChannel } from 'node:diagnostics_channel';
import type { CommandTraceContext } from 'ioredis';
import type { SlowOperationLogging } from '../../logger/types.ts';

export const SLOW_REDIS_COMMAND_MESSAGE = 'slow redis command';

/** The diagnostics_channel TracingChannel ioredis (6.x) publishes every command on, from write to reply. */
const IOREDIS_COMMAND_CHANNEL = 'ioredis:command';

/**
 * Warns about every Redis command that took longer than thresholdMs: its name and durationMs only, never the key or
 * the arguments (keys carry ids, values carry cached data). ioredis publishes each command on a process-wide tracing
 * channel, so this observes every client in the process; call it once at start-up. asyncEnd runs in the context the
 * command was sent from, so the line carries that request's id. Returns the function that stops observing.
 */
export function observeSlowRedisCommands(slow: SlowOperationLogging): () => void {
  const channel = tracingChannel<CommandTraceContext>(IOREDIS_COMMAND_CHANNEL);
  const startedAt = new WeakMap<CommandTraceContext, number>();
  const subscribers = {
    start: (command: CommandTraceContext): void => {
      startedAt.set(command, performance.now());
    },
    asyncEnd: (command: CommandTraceContext): void => {
      const started = startedAt.get(command);
      if (started === undefined) return;
      const elapsedMs = performance.now() - started;
      if (elapsedMs <= slow.thresholdMs) return;
      slow.log.warn({ command: command.command, durationMs: Math.round(elapsedMs) }, SLOW_REDIS_COMMAND_MESSAGE);
    },
  };
  channel.subscribe(subscribers);
  return () => {
    channel.unsubscribe(subscribers);
  };
}
