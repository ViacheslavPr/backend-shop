---
name: code-structure
description: Orders Lab source layout rules — how files are grouped into folders inside src/ and test/ of every package and app, pinned paths that must not move, where the shared types file lives. Use when creating, moving or reviewing files in this monorepo.
---

# Code structure

## Pinned paths — never move
A file whose path is written outside its own imports stays where it is:
- entries in `package.json` `exports`, `main`, `scripts` (e.g. `src/index.ts`, `src/testing/index.ts`, `src/testing/prepare.ts`, `src/process.ts`, `src/app.ts`, `src/server.ts`, `src/main.ts`, `src/seed.ts`);
- paths in tool configs: `prisma.config.ts` (`seed`), `vitest.config.ts` (`globalSetup`, `include`), `tsconfig.json`;
- paths that tests or helpers assert or spawn as strings (e.g. `src/server.ts` in `startServiceProcess`, folder names scanned by `process-entry.test.ts`: `config/`, `server/`).
To move a pinned file, the change must be planned and approved as a behavior change, not a restructure.

## Root of `src/`
Only these files may sit directly in `src/`:
- `index.ts` and other pinned entry points (see above);
- `types.ts` — the package's single types file (see `typescript-rules`);
- `config.ts` of an app.

Everything else lives in a folder.

## Folders
- **First level = area of the domain or infrastructure**, not a technical layer: `auth/`, `catalog/`, `orders/`, `outbox/`, `redis/`. Never `services/`, `helpers/`, `utils/`, `mappers/` across the whole package.
- **One folder = one topic.** When an area mixes two or more topics, each topic with 2+ files gets its own subfolder, whatever the file count. A topic is a group of files that change together: one flow (`orders/create/`, `orders/status/`, `orders/history/`, `worker/src/outbox/processing/`) or one entity with its operations (`auth/credentials/` = password hashing, register, verify; `auth/refresh-tokens/` = issue, rotate, revoke, store; `outbox/store/` = claim, mark, row mapping). Test: can you name the folder's content in two or three words without "and"? If not, split it.
- A file used by several topics of one area goes to `<area>/internal/`.
- Code used by several areas of one package goes to `src/shared/`.
- At most 7 files per folder (`test/support/` excepted).
- Topic folders and `internal/` need at least 2 files. An area folder may hold a single file when the package's other areas are folders (e.g. `contracts/src/auth/auth.ts`).
- A package with at most 3 source files besides `index.ts`/`types.ts` stays flat (e.g. `logger`).
- In apps, `routes/` is the area of the HTTP surface (route handlers and their request schemas), not a forbidden technical layer.
- `testing/` holds test helpers exported via the `./testing` subpath; it is not production code.

## Files
- kebab-case; the file is named after its main export (`create-order.ts` exports `createOrder`).
- A file under ~10 lines that only serves one neighbour may be merged into it — only when the approved target tree says so, contents copied verbatim.

## Tests
- `test/` mirrors the first level of `src/`: `src/orders/create/create-order.ts` → `test/orders/create-order.test.ts`. Tests of the package as a whole (public API, exports, process entry) stay in `test/`.
- Shared helpers in `test/support/`; `global-setup.ts` stays in `test/` (pinned by `vitest.config.ts`).

## Public API
- Other packages import only `@orders/<pkg>` and the subpaths in its `package.json` `exports`. A restructure must not change `exports` or the list of names exported by any entry.

## Restructuring
Moving files is a refactor: follow `safe-refactor`.
