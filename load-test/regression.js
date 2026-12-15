// Load regression of both APIs on the orders-load stack (load-test/compose.load.yaml), seeded by load-test/seed.sql.
// Run with k6 (not Node): commands, profiles and the last results are in load-test/README.md.
//   PROFILE=load (default): every scenario at a constant rate for DURATION (3m).
//   PROFILE=stress: every rate ramps to 2x, 4x and 8x, to find where the stack stops keeping up.
//   SKIP=a,b / ONLY=a,b: leave scenarios out / run only these (names: ALL_SCENARIOS below).
// PRIVATE_API_KEY comes from the environment (load-test/.env); the URLs default to the stack's published ports.
// Written for k6 0.48+: no object spread (its old Babel rejects it), so headers are merged with Object.assign.
import http from 'k6/http';
import { check } from 'k6';
const uuidv4 = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 3) | 8).toString(16);
  });

const PUB = __ENV.PUBLIC_URL || 'http://localhost:3020';
const PRIV = __ENV.PRIVATE_URL || 'http://localhost:3021';
const KEY = __ENV.PRIVATE_API_KEY;
const PASSWORD = 'LoadTest-Passw0rd!';
const N = 100000;
const BUYERS = 200;
const DURATION = __ENV.DURATION || '3m';
const STRESS = __ENV.PROFILE === 'stress';

const JSON_H = { 'content-type': 'application/json' };
const PRIV_H = { 'x-api-key': KEY };
const PRIV_JSON_H = { 'x-api-key': KEY, 'content-type': 'application/json' };
const ok = (...codes) => http.expectedStatuses(...codes);

function scenario(exec, rate) {
  if (!STRESS) {
    return {
      executor: 'constant-arrival-rate',
      exec,
      rate,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: Math.max(5, rate),
      maxVUs: rate * 10 + 20,
    };
  }
  return {
    executor: 'ramping-arrival-rate',
    exec,
    startRate: rate,
    timeUnit: '1s',
    preAllocatedVUs: Math.max(5, rate * 2),
    maxVUs: rate * 30 + 50,
    stages: [
      { target: rate * 2, duration: '1m' },
      { target: rate * 4, duration: '1m' },
      { target: rate * 8, duration: '1m' },
      { target: rate * 8, duration: '30s' },
    ],
  };
}

const SKIP = (__ENV.SKIP || '').split(',');
const ONLY = (__ENV.ONLY || '').split(',').filter(Boolean);
const ALL_SCENARIOS = {
  catalog_item: scenario('catalogItem', 200),
  catalog_list: scenario('catalogList', 1),
  buyer_reads: scenario('buyerReads', 100),
  buyer_orders: scenario('buyerOrders', 20),
  auth_session: scenario('authSession', 5),
  register: scenario('register', 2),
  office_reads: scenario('officeReads', 30),
  office_status: scenario('officeStatus', 5),
  office_catalog: scenario('officeCatalog', 3),
};
const scenarios = Object.fromEntries(
  Object.entries(ALL_SCENARIOS).filter(([n]) => !SKIP.includes(n) && (ONLY.length === 0 || ONLY.includes(n))),
);

export const options = {
  setupTimeout: '5m',
  scenarios,
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{scenario:catalog_item}': ['p(95)<100'],
    'http_req_duration{scenario:buyer_reads}': ['p(95)<200'],
    'http_req_duration{scenario:buyer_orders}': ['p(95)<300'],
    'http_req_duration{scenario:office_reads}': ['p(95)<200'],
    'http_req_duration{scenario:office_status}': ['p(95)<300'],
    'http_req_duration{scenario:office_catalog}': ['p(95)<300'],
    'http_req_duration{scenario:auth_session}': ['p(95)<800'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const rnd = (n) => 1 + Math.floor(Math.random() * n);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const bearer = (t) => ({ authorization: `Bearer ${t}`, 'content-type': 'application/json' });

function login(email) {
  const r = http.post(`${PUB}/auth/login`, JSON.stringify({ email, password: PASSWORD }), {
    headers: JSON_H,
    tags: { name: 'POST /auth/login' },
  });
  check(r, { 'login 200': (x) => x.status === 200 });
  return r.status === 200 ? r.json() : null;
}

// Heavy users: ids 1..BUYERS own the most seeded orders (the seed skews user_id towards low ids).
export function setup() {
  const tokens = [];
  for (let i = 1; i <= BUYERS; i++) {
    const t = login(`load-user-${i}@example.test`);
    if (t) tokens.push(t.accessToken);
  }
  return { tokens };
}

export function catalogItem() {
  const r = http.get(`${PUB}/products/${rnd(N)}`, { tags: { name: 'GET /products/:id' } });
  check(r, { 'product 200': (x) => x.status === 200 });
}

export function catalogList() {
  const r = http.get(`${PUB}/products`, { tags: { name: 'GET /products' }, timeout: '30s' });
  check(r, { 'products 200': (x) => x.status === 200 });
}

export function buyerReads(data) {
  const h = bearer(pick(data.tokens));
  const page = http.get(`${PUB}/orders?limit=20`, { headers: h, tags: { name: 'GET /orders (buyer)' } });
  check(page, { 'buyer list 200': (x) => x.status === 200 });
  if (page.status !== 200) return;
  const body = page.json();
  if (body.nextCursor) {
    const next = http.get(`${PUB}/orders?limit=20&cursor=${encodeURIComponent(body.nextCursor)}`, {
      headers: h,
      tags: { name: 'GET /orders (buyer)' },
    });
    check(next, { 'buyer page2 200': (x) => x.status === 200 });
  }
  if (body.items.length === 0) return;
  const id = pick(body.items).id;
  check(http.get(`${PUB}/orders/${id}`, { headers: h, tags: { name: 'GET /orders/:id (buyer)' } }), {
    'buyer order 200': (x) => x.status === 200,
  });
  check(http.get(`${PUB}/orders/${id}/history`, { headers: h, tags: { name: 'GET /orders/:id/history (buyer)' } }), {
    'buyer history 200': (x) => x.status === 200,
  });
}

export function buyerOrders(data) {
  const h = bearer(pick(data.tokens));
  const lines = 1 + Math.floor(Math.random() * 3);
  const items = [];
  for (let i = 0; i < lines; i++) items.push({ productId: rnd(N), quantity: rnd(5) });
  const key = uuidv4();
  const body = JSON.stringify({ items });
  const r = http.post(`${PUB}/orders`, body, {
    headers: Object.assign({}, h, { 'idempotency-key': key }),
    tags: { name: 'POST /orders' },
  });
  check(r, { 'order 201': (x) => x.status === 201 });
  // 1 in 10: a client retry with the same key must replay (200), never create a second order.
  if (r.status === 201 && Math.random() < 0.1) {
    const again = http.post(`${PUB}/orders`, body, {
      headers: Object.assign({}, h, { 'idempotency-key': key }),
      tags: { name: 'POST /orders (replay)' },
    });
    check(again, { 'replay 200 same id': (x) => x.status === 200 && x.json().id === r.json().id });
  }
}

export function authSession() {
  const t = login(`load-user-${rnd(N)}@example.test`);
  if (!t) return;
  const r = http.post(`${PUB}/auth/refresh`, JSON.stringify({ refreshToken: t.refreshToken }), {
    headers: JSON_H,
    tags: { name: 'POST /auth/refresh' },
  });
  check(r, { 'refresh 200': (x) => x.status === 200 });
  if (r.status !== 200) return;
  // The spent token again: reuse detection must refuse it (401) and revoke the family.
  const reuse = http.post(`${PUB}/auth/refresh`, JSON.stringify({ refreshToken: t.refreshToken }), {
    headers: JSON_H,
    tags: { name: 'POST /auth/refresh (reuse)' },
    responseCallback: ok(401),
  });
  check(reuse, { 'reuse 401': (x) => x.status === 401 });
  const out = http.post(`${PUB}/auth/logout`, JSON.stringify({ refreshToken: r.json().refreshToken }), {
    headers: JSON_H,
    tags: { name: 'POST /auth/logout' },
  });
  check(out, { 'logout 204': (x) => x.status === 204 });
}

export function register() {
  const r = http.post(
    `${PUB}/auth/register`,
    JSON.stringify({ email: `load-new-${uuidv4()}@example.test`, name: 'Load New', password: PASSWORD }),
    { headers: JSON_H, tags: { name: 'POST /auth/register' } },
  );
  check(r, { 'register 201': (x) => x.status === 201 });
}

export function officeReads() {
  const status = pick(['CREATED', 'CONFIRMED', 'SHIPPED']);
  const r = http.get(`${PRIV}/orders?limit=50&status=${status}`, {
    headers: PRIV_H,
    tags: { name: 'GET /orders (office)' },
  });
  check(r, { 'office list 200': (x) => x.status === 200 });
  if (r.status === 200 && r.json().nextCursor) {
    const c = encodeURIComponent(r.json().nextCursor);
    check(
      http.get(`${PRIV}/orders?limit=50&status=${status}&cursor=${c}`, {
        headers: PRIV_H,
        tags: { name: 'GET /orders (office)' },
      }),
      { 'office page2 200': (x) => x.status === 200 },
    );
  }
  const id = rnd(N);
  check(http.get(`${PRIV}/orders/${id}`, { headers: PRIV_H, tags: { name: 'GET /orders/:id (office)' } }), {
    'office order 200': (x) => x.status === 200,
  });
  check(
    http.get(`${PRIV}/orders/${id}/history`, { headers: PRIV_H, tags: { name: 'GET /orders/:id/history (office)' } }),
    { 'office history 200': (x) => x.status === 200 },
  );
}

// Moves a random seeded order one step on; 409 is the expected answer for SHIPPED or a lost race.
export function officeStatus() {
  const id = rnd(N);
  const o = http.get(`${PRIV}/orders/${id}`, { headers: PRIV_H, tags: { name: 'GET /orders/:id (office)' } });
  if (o.status !== 200) return;
  const next = { CREATED: 'CONFIRMED', CONFIRMED: 'SHIPPED', SHIPPED: 'CONFIRMED' }[o.json().status];
  const r = http.post(`${PRIV}/orders/${id}/status`, JSON.stringify({ toStatus: next }), {
    headers: PRIV_JSON_H,
    tags: { name: 'POST /orders/:id/status' },
    responseCallback: ok(200, 409),
  });
  check(r, { 'status 200|409': (x) => x.status === 200 || x.status === 409 });
}

export function officeCatalog() {
  if (Math.random() < 0.5) {
    const r = http.patch(`${PRIV}/products/${rnd(N)}/price`, JSON.stringify({ priceMinor: 100 + rnd(99900) }), {
      headers: PRIV_JSON_H,
      tags: { name: 'PATCH /products/:id/price' },
    });
    check(r, { 'price 200': (x) => x.status === 200 });
  } else {
    const r = http.post(
      `${PRIV}/products`,
      JSON.stringify({ name: 'Load New Product', priceMinor: 100 + rnd(99900) }),
      { headers: Object.assign({}, PRIV_JSON_H, { 'idempotency-key': uuidv4() }), tags: { name: 'POST /products' } },
    );
    check(r, { 'product 201': (x) => x.status === 201 });
  }
}
