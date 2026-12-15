---
name: clean-code
description: Orders Lab design and code-shape rules — SOLID, KISS, YAGNI, DRY, no nested if, no long methods, naming. Use when writing or reviewing production code in this monorepo.
---

# Clean code rules

## Design principles

- **SOLID**
  - **S**ingle Responsibility: one reason to change per module/function/class. One file, one responsibility.
  - **O**pen/Closed: extend through new functions/implementations, not by growing `switch`/`if` chains.
  - **L**iskov: implementations of an interface are interchangeable; no "not supported" throws.
  - **I**nterface Segregation: small, focused interfaces/types; consumers depend only on what they use.
  - **D**ependency Inversion: business code depends on abstractions passed in (e.g. `PrismaClient` as a parameter), not on module-level singletons it creates itself.
- **KISS**: the simplest code that satisfies the tests and the spec.
- **YAGNI**: no speculative abstractions, options, layers or config "for later".
- **DRY**: extract only real duplication (same reason to change), not coincidental similarity.

## Code shape

- **No nested `if`.** Use guard clauses and early returns. An `if` sits only at the top level of a function body, never inside another `if`, a loop or a `try`. Replace branching on type/kind with lookup maps or polymorphism.
- **No `else` after `return`/`throw`.**
- **No long methods.** A function does one thing; target ≤ 20 lines, hard limit 30 (excluding type declarations). Split by extracting well-named functions.
- **Max 3 parameters**; beyond that pass a typed object.
- **Pure core, effects at the edges**: DB, I/O, time, randomness are injected, not reached for.
- **Names say intent**: `getOrderTotalMinor`, not `calc`. Booleans read as questions (`isShipped`). No abbreviations except well-known ones (`id`, `url`).
- **No magic numbers/strings**: name them as `const`.
- **Comments** explain _why_, never restate _what_.

## Quick self-check before handing off

- [ ] Any `if` nested inside another block? → guard clause / extract function.
- [ ] Any function > 30 lines or > 3 params? → split / parameter object.
- [ ] Any module doing two unrelated things? → split file.
- [ ] Anything added that no test or spec line requires? → remove.
- [ ] `pnpm lint` clean? It enforces, in production code: functions ≤ 30 lines and ≤ 3 params, `no-else-return`, `no-lonely-if`, `no-nested-ternary`, `no-console`, `consistent-function-scoping`.
