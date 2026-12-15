import type { RedisClient } from '../../../cache/types.ts';
import type {
  RateLimitCount,
  RateLimitCounter,
  RateLimitStore,
  RateLimitStoreCallback,
  RateLimitStoreClass,
  RateLimitStoreOptions,
} from '../../types.ts';

/** Every rate-limit counter lives under this prefix, beside the catalog cache's `orders:v1:products:`. */
export const RATE_LIMIT_KEY_PREFIX = 'orders:rate-limit:';

// A fixed window: the first request of a window creates the counter with the window as its TTL, later ones only count
// and read the TTL left. One script, so two replicas counting the same key at once cannot lose the expiry. A counter
// that has no TTL (PERSIST, a restore without expiries, a stray SET) gets the window again, or it would refuse forever.
const INCREMENT_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 or redis.call('PTTL', KEYS[1]) < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return { current, redis.call('PTTL', KEYS[1]) }
`;
const SCRIPT_KEY_COUNT = 1;

function isCounterReply(reply: unknown): reply is readonly [number, number] {
  return Array.isArray(reply) && reply.length === 2 && reply.every((value) => typeof value === 'number');
}

async function incrementCounter(redis: RedisClient, { key, windowMs }: RateLimitCount): Promise<RateLimitCounter> {
  const reply: unknown = await redis.eval(
    INCREMENT_SCRIPT,
    SCRIPT_KEY_COUNT,
    `${RATE_LIMIT_KEY_PREFIX}${key}`,
    windowMs,
  );
  if (!isCounterReply(reply)) {
    throw new Error(`Unexpected rate-limit counter reply: ${JSON.stringify(reply)}`);
  }
  const [current, ttl] = reply;
  return { current, ttl };
}

function toError(thrown: unknown): Error {
  return thrown instanceof Error ? thrown : new Error(String(thrown));
}

// The plugin's store API is callback-based; a failure goes to onError too, as the plugin drops it (skipOnError).
async function incrementInto(
  options: RateLimitStoreOptions,
  count: RateLimitCount,
  callback: RateLimitStoreCallback,
): Promise<void> {
  let counter: RateLimitCounter;
  try {
    counter = await incrementCounter(options.redis, count);
  } catch (thrown: unknown) {
    const error = toError(thrown);
    options.onError(error);
    callback(error);
    return;
  }
  callback(null, counter);
}

/**
 * The store class @fastify/rate-limit instantiates. Own, not the plugin's RedisStore, for two reasons: under
 * skipOnError the plugin drops a failed count silently, and this store reports it to onError (the fail-open warning);
 * and its keys are `orders:rate-limit:<bucket>:<ip>`, where the plugin's would carry a route prefix (empty for the
 * limiters registerRateLimit builds: `undefinedundefined-`). The bucket is in the key the limiter passes in.
 */
export function redisRateLimitStore(options: RateLimitStoreOptions): RateLimitStoreClass {
  return class RedisRateLimitStore implements RateLimitStore {
    incr(key: string, callback: RateLimitStoreCallback, timeWindow: number): void {
      void incrementInto(options, { key, windowMs: timeWindow }, callback);
    }

    child(): RateLimitStore {
      return this;
    }
  };
}
