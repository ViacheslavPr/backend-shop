---
name: safe-refactor
description: Orders Lab procedure for behavior-preserving changes — moving or renaming files, gathering types, splitting or merging modules. Baseline, backup, path fixing, equal-counts and equal-exports verification, rollback. Use for any change that must not alter behavior.
---

# Safe refactor

A refactor changes where or how code is written, never what it does: no change to logic, names of exports, signatures, values or test assertions. If one is needed, it is a separate, planned task.

## Order
One package at a time. Dependencies before dependents (read `package.json` `dependencies`), packages before apps. Never continue past a failed package.

## Per package
1. **Baseline.** `tsc --noEmit` and tests (see `safe-execution`). Record test files / tests / skipped counts and the exported names of every entry in `package.json` `exports`. Not green → stop, change nothing.
2. **Backup.** `mkdir -p .superpowers/structure-backups && tar -czf .superpowers/structure-backups/<pkg>-<UTC timestamp>.tgz -C <pkg dir> src test`. It is the only undo. Never delete backups.
3. **Change.** Use `mv` for moves. Then fix every path pointing at a moved file:
   - `import`, `import type`, `export … from`, dynamic `import('…')`;
   - strings built from `import.meta.url` (`new URL('../src/…', import.meta.url)`, `fileURLToPath(...)`) — tsc does not check these.
4. **Leftovers.** Grep the package and its README for every old path: zero hits in code. Remove only directories that became empty (`rmdir`).
5. **Verify.** `tsc --noEmit` and tests: counts equal the baseline, all green; exported names of every entry identical.
6. **Failure.** At most 3 fix attempts, editing only paths and type imports. Still red → restore (`rm -rf <pkg>/src <pkg>/test && tar -xzf <backup> -C <pkg dir>`), re-run tests to confirm the baseline, stop and report.

## End
`tsc --noEmit` and tests of every package (dependents catch broken type exports), then `graphify update .`.

## Never edit during a refactor
`package.json`, `tsconfig*.json`, `vitest.config.ts`, `prisma.config.ts`, `prisma/`, `generated/`, `node_modules/`, `.env*`, `pnpm-lock.yaml`, `compose.yaml`, `.claude/`, `docs/`. In tests, only import/URL path strings may change.
