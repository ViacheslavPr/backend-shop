---
name: typescript-rules
description: Orders Lab TypeScript conventions — strict typing without any/as/!, ESM named exports, error handling, async. Use when writing or reviewing any .ts file (code or tests) in this monorepo.
---

# TypeScript rules

- `strict` mode on. No `any`, no type assertions (`x as T`), no non-null `!` (generated code excepted). Use narrowing, type guards and `satisfies`. `as const` is allowed — it narrows, it does not cast.
- ESM only. Named exports only, no default exports (except `vitest.config.ts` and `prisma.config.ts`: Vitest and Prisma load the default export).
- Explicit return types on exported functions.
- `readonly` for data that must not change; prefer `const` and immutable updates.
- Use `unknown` for untrusted input and narrow it (later: Zod at API boundaries).
- Errors: throw `Error` subclasses with a clear message; never swallow errors; never `catch` just to rethrow unchanged.
- `async`/`await` only, no `.then` chains; no floating promises. `void promise` is the one deliberate escape hatch, for a fire-and-forget call that handles its own errors (`void app.register(...)`).
- No unused exports, variables or parameters.
- `pnpm lint` enforces most of these rules (no `any`, no `as` except `as const`, no `!`, `import type` at top level, explicit return types on exports, no default exports, no floating promises except `void`, no `.then`). A finding is fixed, not disabled.

## Where types live

Do not declare a named type in the file that uses it, even a private one used by a single function. Each named `type`/`interface` has exactly one home:

| Kind                                                            | Home                                                                                           |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| domain shape (`Order`, `Product`, `User`, `StatusHistoryEntry`) | `modules/<module>/entities/<name>/index.ts`                                                    |
| other types of a module (inputs, `Deps`, raw row shapes)        | `modules/<module>/types.ts`                                                                    |
| platform / shared types                                         | `types.ts` of that first-level folder (`platform/http/types.ts`, `shared/pagination/types.ts`) |
| HTTP and event shapes                                           | `@orders/contracts`, inferred from the Zod schema                                              |
| app types                                                       | `apps/<app>/src/types.ts`                                                                      |
| seed data shapes                                                | `packages/core/prisma/types.ts`                                                                |
| repository scripts                                              | `scripts/types.ts`                                                                             |
| test helper types (core, contracts, apps)                       | `src/testing/types.ts` of that package or app (see the Tests rule below)                       |

- Files import them with `import type { … } from '<relative>/….ts'`. `index.ts` re-exports the public ones by name with `export type { … }`; never `export * from …` — that would make every internal type public API.
- Always the top-level form `import type { X } from '…'`, never `import { type X } from '…'`: with `verbatimModuleSyntax` the latter is kept as a runtime side-effect import (e.g. it would load Fastify into `@orders/core/process`).
- An entity unit (`entities/<name>/index.ts`) may hold pure functions and constants next to its types (`ALLOWED_TRANSITIONS`, `computeOrderRequestHash`); a `types.ts` file may not.
- One name, one shape. Two different types with the same name get distinct names (area prefix); two `interface` declarations with one name in one file silently merge — never rely on that.
- Types derived from values go to the same home: `type Status = (typeof STATUSES)[number]` — import the value with `import type` (it is only used in a type position).
- `types.ts` contains only type declarations: no runtime code, no classes, no constants, only `import type`. This keeps it safe for Fastify-free entry points such as `@orders/core/process`.
- Error classes stay classes in their own files; they are not types.
- An entry or config file (`app.ts`, `config/index.ts`, `seed.ts`, …) whose types are imported from it keeps exporting them with `export type { X } from '<relative>/types.ts'` (`'./types.ts'` from `app.ts`, `'../types.ts'` from `config/index.ts`), so its export list does not change.
- A file left with no declarations after its types moved out is deleted, and its importers point at the new home.
- Exceptions: a type inferred from a Zod schema under the same name as the schema (`export const Product = z.object(…); export type Product = z.infer<typeof Product>`) stays next to the schema — the value/type pair is one public name; generated code (Prisma), inline generic parameters and one-off inline object types in a single signature (`{ readonly id: string }`) — but a shape used twice gets a name in its home.
- Tests: types used by several test files go in `src/testing/types.ts`; a type used by one test file may stay in it.
