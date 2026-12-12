// Import rules from .claude/skills/code-structure ("Import directions").
// NOT ACTIVE YET: dependency-cruiser 18.9.1 cannot parse with typescript 7.0.x (needs <7.0 or >=7.1) and then
// cruises 0 files and reports success. Once typescript 7.1 is stable and the packages move to it, add
//   "lint:deps": "depcruise packages/core/src packages/core/prisma packages/contracts/src --config .dependency-cruiser.cjs"
// to the root package.json, check the output says it cruised >0 modules, and fix what it finds.
// The rules below have never run against the code: expect to adjust them on first use.
const CORE = '^packages/core/src';
const MOD = `${CORE}/modules`;

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'platform-never-imports-modules',
      severity: 'error',
      from: { path: `${CORE}/platform/` },
      to: { path: `${MOD}/` },
    },
    {
      name: 'shared-imports-neither-platform-nor-modules',
      severity: 'error',
      from: { path: `${CORE}/shared/` },
      to: { path: [`${CORE}/platform/`, `${MOD}/`, '^packages/core/generated/'] },
    },
    {
      name: 'other-module-only-through-its-index',
      comment: 'A module reaches another module only through modules/<name>/index.ts.',
      severity: 'error',
      from: { path: `${MOD}/([^/]+)/` },
      to: { path: `${MOD}/[^/]+/`, pathNot: [`${MOD}/$1/`, `${MOD}/[^/]+/index\\.ts$`] },
    },
    {
      name: 'only-allowed-module-edges',
      comment: 'Allowed: orders -> catalog, orders -> outbox, catalog -> outbox. auth and outbox import no module.',
      severity: 'error',
      from: { path: `${MOD}/(auth|outbox)/` },
      to: { path: `${MOD}/`, pathNot: `${MOD}/$1/` },
    },
    {
      name: 'catalog-imports-only-outbox',
      severity: 'error',
      from: { path: `${MOD}/catalog/` },
      to: { path: `${MOD}/(auth|orders)/` },
    },
    {
      name: 'orders-does-not-import-auth',
      severity: 'error',
      from: { path: `${MOD}/orders/` },
      to: { path: `${MOD}/auth/` },
    },
    {
      name: 'prisma-only-in-repositories-and-platform-db',
      comment: 'Generated Prisma code is touched only by repositories, platform/db and the prisma/ folder.',
      severity: 'error',
      from: { path: `${CORE}/`, pathNot: [`${MOD}/[^/]+/repositories/`, `${CORE}/platform/db/`, `${CORE}/testing/`, '\\.test\\.ts$'] },
      to: { path: '^packages/core/generated/' },
    },
    {
      name: 'entities-are-pure',
      severity: 'error',
      from: { path: `${MOD}/[^/]+/entities/` },
      to: { path: [`${MOD}/[^/]+/(services|repositories|cache|mappers)/`, `${CORE}/platform/`] },
    },
    {
      name: 'repositories-do-not-import-services-or-mappers',
      severity: 'error',
      from: { path: `${MOD}/[^/]+/repositories/` },
      to: { path: `${MOD}/[^/]+/(services|mappers|cache)/` },
    },
    {
      name: 'no-runtime-fastify-outside-http',
      comment: '@orders/core and /process must load without Fastify (the worker has no HTTP server).',
      severity: 'error',
      from: { path: `${CORE}/`, pathNot: [`${CORE}/platform/http/`, `${CORE}/http\\.ts$`, `${CORE}/testing/`, '\\.test\\.ts$'] },
      to: { path: 'node_modules/fastify/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'contracts-import-only-zod',
      severity: 'error',
      from: { path: '^packages/contracts/src/', pathNot: '\\.test\\.ts$' },
      to: { path: ['^packages/core/', '^apps/', 'node_modules/(?!zod/)'] },
    },
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true, dependencyTypesNot: ['type-only'] },
    },
  ],
  options: {
    doNotFollow: { path: ['node_modules', '^packages/core/generated/'] },
    exclude: { path: ['/node_modules/', '/\\.vitest/'] },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'packages/core/tsconfig.json' },
    enhancedResolveOptions: { exportsFields: ['exports'], conditionNames: ['import', 'default'], extensions: ['.ts', '.js'] },
  },
};
