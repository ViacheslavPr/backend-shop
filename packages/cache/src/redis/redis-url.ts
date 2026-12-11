import { z } from 'zod';

/** A Redis connection URL (`redis://` or TLS `rediss://`), for service configs. */
export const RedisUrl = z.url({ protocol: /^rediss?$/ });
