---
name: real-tests
description: Orders Lab testing rules — real (non-superficial) Vitest tests against real PostgreSQL, exact failure reasons, state-after-failure checks, boundaries, full-data assertions, TDD. Use when writing or reviewing tests in this monorepo.
---

# Real tests

## TDD

1. Write the test from the spec/plan.
2. Run it and confirm it fails **for the right reason** (missing function/table/constraint — not a typo or broken setup). Record the reason.
3. Only then is code written.

## What makes a test real

- **Real dependencies.** Services and repositories run against the real PostgreSQL (test database) and Redis DB 15 from `compose.yaml`. No mocks of the DB, Prisma, Redis or the code under test. Mock only what you cannot control (e.g. time), only through injection.
- **Pure code is tested directly.** Entities, mappers and contracts have no I/O: call them with explicit inputs, no DB setup.
- **Where.** The test lives in the unit folder of the code it tests: `services/order/index.ts` → `services/order/index.test.ts`, extra flows in `services/order/tests/<flow>.test.ts`; tests of a joint between modules in `src/seams/<name>/index.test.ts`; shared helpers come from `src/testing/` (see `code-structure`).
- **Negative tests assert the exact reason.** Prisma error code (`P2002`, `P2003`, …) and/or the violated constraint name — never a bare `rejects`/`toThrow()`.
- **State after failure.** After a rejected operation, re-read the DB and assert nothing changed (row counts and values).
- **Boundaries.** Every rule gets the last valid value (passes) and the first invalid value (fails): e.g. `quantity` 1 ✓ / 0 ✗, price 0 ✓ / -1 ✗, int4 max ✓ / max+1 ✗.
- **Full expected data.** Compare whole rows/collections with `toEqual` against explicit expected values. Counts alone are not an assertion.
- **Physical schema.** Types, nullability, PK, FK delete rules, indexes, enum values are verified via `information_schema`/`pg_catalog`, not via Prisma.
- **Invariants.** Where the spec states an invariant, test it over all data.
- **Containment.** A test touching only entity A asserts entity B is untouched.
- **Edge cases.** Per input: empty/null, zero, negative, min, max, max+1, empty collection, non-existent id, duplicate.
- **Corner cases.** Combinations: several limits at once (max × max → overflow), re-run (idempotency), failure mid-operation (rollback, no partial writes), referenced-row deletion.
- **Seams.** Test the joints, not only the parts: Prisma schema ↔ migration ↔ real DB (structure via `pg_catalog`), raw SQL results ↔ TS types (`bigint`), package public API ↔ consumer imports, env/config ↔ code (tests use only the test DB), transaction boundaries.
- **Would it catch a bug?** If the implementation were removed or broken, the test must fail.

## Structure and style

- Vitest. `describe` per behavior area; `it` names state the behavior (`rejects the same product twice in one order`).
- Arrange–Act–Assert, visibly separated. One behavior per test.
- Each test sets up its own data (`truncateAll()` in `beforeEach`); no order dependence.
- Table-driven cases via `it.each`.
- Expected values written explicitly, copied from the spec. No `toMatchSnapshot` files.
- No `skip`, `only`, `todo`, commented-out tests, or conditional assertions (`if` in a test).
- Clean up anything created outside truncate (triggers, temp tables) in `finally`/`afterEach`.

## Red flags (reviewers reject these)

`pnpm lint` already rejects `skip`/`only`, commented-out tests, conditional `expect` and conditional tests, and `toThrow()` without a message; the rest a reviewer checks.

- bare `rejects` / `toThrow()`;
- no DB re-read after a rejected operation;
- failing case without its passing boundary;
- count-only assertions;
- mocks of DB/Prisma/code under test;
- `skip`/`only`/`todo`, `if` in tests, snapshot files;
- a test that still passes with the implementation deleted.
