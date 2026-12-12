/** Well-formed connection strings for config tests: parsed, never connected to. */
export const FAKE_DATABASE_URL = 'postgresql://u:p@127.0.0.1:5433/orders_test';
export const FAKE_REDIS_URL = 'redis://127.0.0.1:6380/0';
/** REDIS_URL as the apps' .env.example sets it (the compose Redis, DB 0). */
export const LOCAL_REDIS_URL = 'redis://localhost:6380/0';
