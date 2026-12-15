---
name: safe-refactor
description: Orders Lab procedure for behavior-preserving changes — moving or renaming files, gathering types, splitting or merging modules and packages. Baseline, backup, path fixing, equal-counts and equal-exports verification, rollback. Use for any change that must not alter behavior.
---

# Safe refactor

A refactor changes where or how code is written, never what it does: no change to logic, signatures, values or test assertions. If one is needed, it is a separate, planned task.

## Unit of work

One **unit** at a time: a module of `packages/core` (`modules/<name>`), a first-level folder of `platform/` or `shared/`, `packages/contracts`, or one app. Dependencies before dependents (contracts → shared → platform → modules in the order `outbox`, `catalog`, `auth`, `orders` → apps). Never continue past a failed unit.
Exception: merging several packages into one is a single unit (old and new packages cannot import each other mid-way). It is done by a script driven by an explicit old → new file map, with a full backup of `apps/` and `packages/` and a baseline of every test name (not only counts) taken first.

## Per unit

1. **Baseline.** `tsc --noEmit` and tests of every package and app the unit is imported by (see `safe-execution`), `pnpm lint` and `pnpm format:check`. Record per package: test files / tests / skipped counts, and the exported names of every entry in `package.json` `exports`. Not green → stop, change nothing.
2. **Backup.** `mkdir -p .superpowers/structure-backups && tar -czf .superpowers/structure-backups/<unit>-<UTC timestamp>.tgz <every directory the unit touches>`. It is the only undo besides git. Never delete backups.
3. **Change.** Use `mv` (or `git mv`) for moves. A test file moves into the unit folder of the code it tests in the same step (`<unit>/index.test.ts` or `<unit>/tests/<flow>.test.ts`). Moving a file one folder deeper adds one `../` to every relative path it holds, including `new URL(…, import.meta.url)`; a test that asserts its own file name (e.g. in a stack trace) must follow the new path. Then fix every path pointing at a moved file:
   - `import`, `import type`, `export … from`, dynamic `import('…')`;
   - strings built from `import.meta.url` (`new URL('../src/…', import.meta.url)`, `fileURLToPath(...)`) — tsc does not check these;
   - path strings in tests that scan or spawn files.

   Moving a file into or out of `testing/`, `fixtures/` or a `*.test.ts` name changes which `.oxlintrc.json` overrides apply to it: production rules (function length, parameter count, `no-console`, ...) start or stop applying.

4. **Leftovers.** Grep the whole repo (code, READMEs, docs) for every old path: zero hits in code. Remove only directories that became empty (`rmdir`).
5. **Verify.** `tsc --noEmit` and tests of the same packages as the baseline, `pnpm lint` and `pnpm format:check` clean. Total test count across them equals the baseline (tests may move between packages, none may disappear); all green; exported names of every entry identical, except renames the approved plan lists.
6. **Failure.** At most 3 fix attempts, editing only paths and type imports. Still red → restore from the backup, re-run tests to confirm the baseline, stop and report.

## End

`tsc --noEmit` and tests of every package and app, `pnpm lint` and `pnpm format:check`, then `graphify update .` if graphify is installed.

## Never edit during a refactor

`tsconfig*.json`, `vitest.config.ts`, `prisma.config.ts`, `prisma/`, `generated/`, `node_modules/`, `.env*`, `pnpm-lock.yaml`, `compose.yaml`, `.oxlintrc.json`, `.oxfmtrc.json`, `.editorconfig`, `.claude/`, `docs/`, and `package.json` — **unless the approved plan lists that exact file and change** (merging packages needs new `exports`, dependencies and `vitest` `include`). Lockfile changes only through `pnpm install`, only when the plan says so. In tests, only import/URL path strings may change.
