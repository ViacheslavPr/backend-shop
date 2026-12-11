---
name: typescript-rules
description: Orders Lab TypeScript conventions — strict typing without any/as/!, ESM named exports, error handling, async. Use when writing or reviewing any .ts file (code or tests) in this monorepo.
---

# TypeScript rules

- `strict` mode on. No `any`, no type assertions (`x as T`), no non-null `!` (generated code excepted). Use narrowing, type guards and `satisfies`. `as const` is allowed — it narrows, it does not cast.
- ESM only. Named exports only, no default exports.
- Explicit return types on exported functions.
- `readonly` for data that must not change; prefer `const` and immutable updates.
- Use `unknown` for untrusted input and narrow it (later: Zod at API boundaries).
- Errors: throw `Error` subclasses with a clear message; never swallow errors; never `catch` just to rethrow unchanged.
- `async`/`await` only, no `.then` chains; no floating promises.
- No unused exports, variables or parameters.

## Types file — one per package
- Every named `type` and `interface` of a package or app lives in **one file: `src/types.ts`**. Do not declare types in the file that uses them, even private ones used by a single function.
- Files import them with `import type { … } from '<relative>/types.ts'`. `index.ts` re-exports the public ones by name with `export type { … }`; never `export * from './types.ts'` — that would make every internal type public API.
- Always the top-level form `import type { X } from '…'`, never `import { type X } from '…'`: with `verbatimModuleSyntax` the latter is kept as a runtime side-effect import (e.g. it would load Fastify into `@orders/http-kit/process`).
- One name, one shape. Two different types with the same name get distinct names (area prefix); two `interface` declarations with one name in one file silently merge — never rely on that.
- Types derived from values go there too: `type Product = z.infer<typeof productSchema>`, `type Status = (typeof STATUSES)[number]` — import the value with `import type` (it is only used in a type position).
- `types.ts` contains only type declarations: no runtime code, no classes, no constants, only `import type`. This keeps it safe for Fastify-free entry points such as `@orders/http-kit/process`.
- Error classes stay classes in their own files; they are not types.
- A pinned entry file (`app.ts`, `config.ts`, `seed.ts`, …) whose types are imported from it keeps exporting them with `export type { X } from './types.ts'`, so its export list does not change.
- A file left with no declarations after its types moved out is deleted, and its importers point at `types.ts`.
- Exceptions: a type inferred from a Zod schema under the same name as the schema (`export const Product = z.object(…); export type Product = z.infer<typeof Product>`) stays next to the schema — the value/type pair is one public name; generated code (Prisma), inline generic parameters and one-off inline object types in a single signature (`{ readonly id: string }`) — but a shape used twice gets a name in `types.ts`.
- Tests: types used by several test files go in `test/support/types.ts`; a type used by one test file may stay in it.
