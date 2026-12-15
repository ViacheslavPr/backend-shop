// Import rules of .claude/skills/code-structure ("Import directions"), checked by `pnpm lint:deps`.
// Parser: swc (@swc/core, approved by the user together with dependency-cruiser). dependency-cruiser 18.9 cannot use
// typescript 7.0.x (it needs <7.0 or >=7.1); without a parser it cruises 0 TypeScript files and reports success. Once
// typescript >=7.1 is installed, `parser` can go.
// `pnpm lint:deps` also fails when a TypeScript file on disk was not cruised (see scripts/lint-deps), so a silent
// parser loss shows.
const CORE = '^packages/core/src';
const MOD = `${CORE}/modules`;
const TEST_FILE = '\\.test\\.ts$';
/** The entries in @orders/core's package.json "exports": the only core files an app may import. */
const CORE_ENTRIES = `${CORE}/(index|http|process|testing/index|testing/prepare|testing/global-setup)\\.ts$`;
/** A file of an npm package, anchored on the package segment, whether pnpm's `.pnpm/<pkg>@<v>/node_modules/` or not. */
const npmPackage = (names) => `(^|/)node_modules/(${names})/`;
/** A file of any npm package but those named: the last `node_modules/<pkg>/` of the path is not one of them. */
const npmPackageExcept = (names) => `(^|/)node_modules/(?!(${names})/|\\.pnpm/)[^/]+/((?!node_modules/).)*$`;
const PRISMA = [npmPackage('@prisma/[^/]+'), '^packages/core/generated/'];
const FASTIFY = npmPackage('fastify|@fastify/[^/]+');
const DRIVERS = npmPackage('ioredis|pg|@prisma/[^/]+|fastify|@fastify/[^/]+');

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'A cycle is never allowed (type-only imports do not load anything at runtime).',
      severity: 'error',
      from: {},
      to: { circular: true, dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'platform-never-imports-modules',
      severity: 'error',
      from: { path: `${CORE}/platform/` },
      to: { path: `${MOD}/` },
    },
    {
      name: 'shared-imports-nothing-above-it',
      comment:
        'shared imports neither platform nor modules (nor Prisma, which only platform/db and repositories touch).',
      severity: 'error',
      from: { path: `${CORE}/shared/` },
      to: { path: [`${CORE}/platform/`, `${MOD}/`, ...PRISMA] },
    },
    {
      name: 'other-module-only-through-its-index',
      comment: 'A module reaches another module only through modules/<name>/index.ts.',
      severity: 'error',
      from: { path: `${MOD}/([^/]+)/` },
      to: { path: `${MOD}/[^/]+/`, pathNot: [`${MOD}/$1/`, `${MOD}/[^/]+/index\\.ts$`] },
    },
    // Module edges, as allow-lists: orders -> catalog, orders -> outbox, catalog -> outbox; nothing else.
    {
      name: 'orders-imports-only-catalog-and-outbox',
      severity: 'error',
      from: { path: `${MOD}/orders/` },
      to: { path: `${MOD}/`, pathNot: `${MOD}/(orders|catalog|outbox)/` },
    },
    {
      name: 'catalog-imports-only-outbox',
      severity: 'error',
      from: { path: `${MOD}/catalog/` },
      to: { path: `${MOD}/`, pathNot: `${MOD}/(catalog|outbox)/` },
    },
    {
      name: 'auth-and-outbox-import-no-module',
      severity: 'error',
      from: { path: `${MOD}/(auth|outbox)/` },
      to: { path: `${MOD}/`, pathNot: `${MOD}/$1/` },
    },
    {
      name: 'new-module-imports-no-module',
      comment: 'A module not named above has no allowed edge yet: add it to the allow-list on purpose.',
      severity: 'error',
      from: { path: `${MOD}/([^/]+)/`, pathNot: `${MOD}/(orders|catalog|auth|outbox)/` },
      to: { path: `${MOD}/`, pathNot: `${MOD}/$1/` },
    },
    {
      name: 'entities-are-pure',
      comment:
        'Entities never import repositories, services, caches, mappers, platform or a driver (Prisma, pg, Redis, Fastify).',
      severity: 'error',
      from: { path: `${MOD}/[^/]+/entities/` },
      to: {
        path: [
          `${MOD}/[^/]+/(services|repositories|cache|mappers)/`,
          `${CORE}/platform/`,
          '^packages/core/generated/',
          DRIVERS,
        ],
      },
    },
    {
      name: 'mappers-import-only-entities-and-contracts',
      comment: "A mapper turns its module's entities into contracts DTOs: nothing else, type-only imports included.",
      severity: 'error',
      from: { path: `${MOD}/([^/]+)/mappers/` },
      to: { pathNot: [`${MOD}/$1/entities/`, '^packages/contracts/src/'] },
    },
    {
      name: 'repositories-import-only-platform-db',
      comment:
        'Of platform, a repository needs the database only: no platform/http, platform/cache, platform/logger or ' +
        'platform/process. The outbox repository has its own rule below.',
      severity: 'error',
      from: { path: `${MOD}/[^/]+/repositories/`, pathNot: `${MOD}/outbox/repositories/outbox/` },
      to: { path: `${CORE}/platform/`, pathNot: `${CORE}/platform/db/` },
    },
    {
      name: 'outbox-repository-imports-only-platform-db-and-log-context',
      comment:
        'The one exception to the rule above: the outbox repository also reads platform/logger/log-context ' +
        '(AsyncLocalStorage, no I/O) to store the request id with each event, so no service signature carries it.',
      severity: 'error',
      from: { path: `${MOD}/outbox/repositories/outbox/` },
      to: { path: `${CORE}/platform/`, pathNot: [`${CORE}/platform/db/`, `${CORE}/platform/logger/log-context/`] },
    },
    {
      name: 'repositories-import-no-services-or-mappers',
      severity: 'error',
      from: { path: `${MOD}/[^/]+/repositories/` },
      to: { path: `${MOD}/[^/]+/(services|mappers|cache)/` },
    },
    {
      name: 'prisma-only-in-repositories-and-platform-db',
      comment:
        'The generated client and @prisma/* load only in repositories/ and platform/db/ (type-only imports may go ' +
        'anywhere). src/index.ts re-exports Prisma and PrismaClient: the package entry is how apps get them.',
      severity: 'error',
      from: {
        path: `${CORE}/`,
        pathNot: [
          `${MOD}/[^/]+/repositories/`,
          `${CORE}/platform/db/`,
          `${CORE}/index\\.ts$`,
          `${CORE}/testing/`,
          TEST_FILE,
        ],
      },
      to: { path: PRISMA, dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'only-tests-import-testing',
      comment: 'Only *.test.ts files and files inside a testing/ folder may import from testing/.',
      severity: 'error',
      from: { pathNot: [TEST_FILE, '/testing/'] },
      to: { path: '/src/testing/' },
    },
    {
      name: 'core-entries-never-reach-fastify',
      comment:
        '@orders/core and @orders/core/process load without Fastify: the worker has no HTTP server. Checked by ' +
        'reachability from the two entries, so an indirect import through any number of files counts too.',
      severity: 'error',
      from: { path: `${CORE}/(index|process)\\.ts$` },
      to: { path: FASTIFY, reachable: true },
    },
    {
      name: 'apps-import-only-core-entries',
      comment: 'Apps import @orders/core and the subpaths in its package.json "exports", never its internals.',
      severity: 'error',
      from: { path: '^apps/' },
      to: { path: '^packages/core/', pathNot: CORE_ENTRIES },
    },
    {
      name: 'apps-import-no-other-app',
      comment:
        'Tests included: apps meet only through @orders/core (e.g. the catalog cache keys), so each app tests its ' +
        'side of that contract alone.',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'contracts-import-only-zod',
      comment: '@orders/contracts is also consumed by the frontend: of npm packages, Zod only (its tests may use any).',
      severity: 'error',
      from: { path: '^packages/contracts/src/', pathNot: TEST_FILE },
      to: { path: npmPackageExcept('zod') },
    },
    {
      name: 'contracts-import-no-core',
      comment:
        'contracts sits below core: not even its tests import it (no package imports an app: core-imports-no-app).',
      severity: 'error',
      from: { path: '^packages/contracts/src/' },
      to: { path: '^packages/core/' },
    },
    {
      name: 'contracts-use-no-node-builtins',
      severity: 'error',
      from: { path: '^packages/contracts/src/', pathNot: TEST_FILE },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'core-imports-no-app',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
  ],
  options: {
    parser: 'swc',
    tsPreCompilationDeps: true,
    doNotFollow: { path: ['node_modules', '^packages/core/generated/'] },
    exclude: { path: ['/\\.vitest/', '/fixtures/'] },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'default'],
      extensions: ['.ts', '.js'],
    },
  },
};
