# syntax=docker/dockerfile:1

# ---- Build stage -----------------------------------------------------------
# Full Node image (the version in .node-version, as in the runtime stage) so the native
# better-sqlite3 addon compiles/installs against the right ABI.
FROM node:26.15.0-bookworm AS build
WORKDIR /app

# Node 26 comes without Corepack, so pnpm is installed with npm, at a fixed version.
RUN npm install -g pnpm@12.6.0

# Copy only the manifest + config the postinstall `nuxt prepare` needs, so the
# dependency layer (including the slow better-sqlite3 native build) stays cached
# when only app code changes. `.dockerignore` keeps node_modules/, .output/,
# data/, and secrets out of the build context.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml nuxt.config.ts tsconfig.json ./
COPY i18n ./i18n

# Frozen install (build scripts enabled so better-sqlite3 builds its binary).
RUN pnpm install --frozen-lockfile

# Copy the rest of the source and produce the self-contained Nitro bundle.
COPY . .
RUN pnpm build

# ---- Runtime stage ---------------------------------------------------------
# Slim image carrying only the Nitro output (which bundles its server deps,
# including the better-sqlite3 native binary built in the matching base above).
FROM node:26.15.0-bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production
# Nitro's node-server listens on $HOST:$PORT.
ENV HOST=0.0.0.0 PORT=3000
# SQLite DB + generated audio live here; mount it as a volume to persist them.
ENV NUXT_DATA_DIR=/app/data

COPY --from=build /app/.output ./.output

EXPOSE 3000
CMD ["node", ".output/server/index.mjs"]
