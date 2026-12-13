# syntax=docker/dockerfile:1
# Migration image: applies packages/core/prisma/migrations with `prisma migrate deploy` (never resets, never seeds).
# Build context is the repository root:
#   docker build -f packages/core/Dockerfile -t orders-lab/migrate .
# Run with DATABASE_URL set to the target database.

# Pinned by digest. The Node version must start with the version in .nvmrc (ci.yml checks it).
ARG NODE_IMAGE=node:26.15.0-alpine3.25@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e

# --- build: @orders/core with its devDependencies, the only place the Prisma CLI is installed ---------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json ./
# pnpm at the exact package.json "packageManager" version.
RUN npm install --global "$(node -p "require('./package.json').packageManager.split('+')[0]")"
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/contracts/package.json packages/contracts/
COPY packages/core/package.json packages/core/
RUN --mount=type=cache,id=orders-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @orders/core --store-dir=/pnpm/store

# --- runtime --------------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runtime
# Nothing installs packages at runtime: drop npm and npx.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app /app
COPY packages/core/prisma.config.ts packages/core/
COPY packages/core/prisma/schema.prisma packages/core/prisma/
COPY packages/core/prisma/migrations packages/core/prisma/migrations
WORKDIR /app/packages/core
USER node
# Exec form; the .bin/prisma shim runs the CLI with node.
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]
