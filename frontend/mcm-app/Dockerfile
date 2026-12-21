# ── Stage 1: Build ───────────────────────────────────────────────────────────
# Installs all deps and runs expo export to produce the server bundle.
# Build context must be the monorepo root:
#   docker build -t mcm-bff:latest -f frontend/mcm-app/Dockerfile .
# renovate-matured: 20261221030415
FROM node:26.14.0-alpine3.23@sha256:b8c56f4bf34a261b6f580d6b0bc56cee3bd0271208a8457935d47d5778b411cc AS builder

# glibc compatibility — required by some native Node modules (ioredis, etc.)
RUN apk add --no-cache gcompat

WORKDIR /app

# Copy workspace manifests and lockfile so pnpm can resolve all deps.
# @mcm/design-system (packages/*) is a workspace dependency of mcm-app — its
# manifest must be present or pnpm install --frozen-lockfile fails with
# ERR_PNPM_WORKSPACE_PKG_NOT_FOUND (feature 015).
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .pnpmfile.cjs ./
COPY frontend/mcm-app/package.json ./frontend/mcm-app/
COPY packages/design-system/package.json ./packages/design-system/

# pnpm at exactly the root package.json `packageManager` version — no second copy of it here
# (item #225), and no corepack, which Node 26 no longer bundles (item #992).
COPY scripts/install-pnpm.sh /build-scripts/install-pnpm.sh
RUN sh /build-scripts/install-pnpm.sh

# Install all dependencies (including devDeps needed for the Expo/Metro build)
RUN pnpm install --frozen-lockfile

# Copy the app source + the design-system source (consumed as TS source —
# its package main is index.ts; Metro/expo export transpiles it directly).
COPY frontend/mcm-app/ ./frontend/mcm-app/
COPY packages/design-system/ ./packages/design-system/

# pnpm workspace symlinks break inside Docker — the virtual store's symlinks
# resolve to host paths that don't exist in the container. pnpm deploy creates
# a standalone directory with a flat node_modules (no symlinks) that works
# correctly inside the container.
RUN pnpm deploy --filter=mcm-app --legacy /app/standalone

WORKDIR /app/standalone

# Bake web build-time env vars.
# EXPO_PUBLIC_BFF_BASE_URL is intentionally empty — the web client uses
# relative URLs when served from the same origin as the BFF.
ARG EXPO_PUBLIC_BFF_BASE_URL=""
ENV EXPO_PUBLIC_BFF_BASE_URL=$EXPO_PUBLIC_BFF_BASE_URL

# The browser performs the OAuth authorize redirect, so the public Keycloak host must be inlined into
# the web bundle here (Metro only inlines EXPO_PUBLIC_*). Prod passes https://auth.<BASE_DOMAIN>; when
# empty (local/dev/CI) the client falls back to KEYCLOAK_URL / the localhost:8099 default.
ARG EXPO_PUBLIC_KEYCLOAK_URL=""
ENV EXPO_PUBLIC_KEYCLOAK_URL=$EXPO_PUBLIC_KEYCLOAK_URL

# Feature 114 (research R4): CI's coverage build passes EXPORT_SOURCE_MAPS=true so V8 coverage taken
# from the running BFF (and the browser) can be mapped back to src/. Default false: the production
# image ships no *.map, exactly as before. The bundle check below reads only *.js, so maps never
# reach it.
ARG EXPORT_SOURCE_MAPS=false

# Generate the Expo Router server bundle into dist/
RUN if [ "$EXPORT_SOURCE_MAPS" = "true" ]; then \
      npx expo export --platform web --source-maps; \
    else \
      npx expo export --platform web; \
    fi

# Gate on what the bundle reaches for at RUNTIME by bare specifier (item #249). The deps stage below
# prunes the shipped dependency tree to the closure of what `node server.js` can actually load, and
# the one thing that closure walk cannot see is a package named only by a string inside a minified
# bundle — `@copilotkit/runtime` reaches its LangChain/OpenAI adapters through
# `createRequire(globalThis.__ExpoImportMetaRegistry.url)`. This check re-derives that specifier set
# from the bundle just exported and FAILS THE BUILD if one appears that the prune script has not
# accounted for, so a CopilotKit or LangChain upgrade that adds a provider is a red build here
# rather than a route that 500s the first time a user hits it in production.
# The script imports scripts/lib/argv-contract.mjs (item #500 — it DELETES, so an unrecognised
# argument must be refused rather than left running the default). The import resolves relative
# to the script, so the lib has to travel with it or the build fails on a missing module.
COPY scripts/prune-bff-runtime-modules.mjs /build-scripts/prune-bff-runtime-modules.mjs
COPY scripts/lib/argv-contract.mjs /build-scripts/lib/argv-contract.mjs
RUN node /build-scripts/prune-bff-runtime-modules.mjs --check-bundle dist/server

# ── Stage 2: Production dependency tree ───────────────────────────────────────
# Resolves the workspace and materializes a standalone PRODUCTION tree at
# /app/runtime. This is its own stage rather than part of the runner because the
# work leaves ~2 GB of build-only residue behind that the runtime never touches:
# the full workspace install at /app/node_modules (1.6 GB — devDeps included,
# because pnpm resolves the whole graph before --prod filters it) plus pnpm's
# content-addressable store under /root (~390 MB). Done in the runner, all of
# that is baked into the shipped image; done here, only /app/runtime is copied
# out. Measured 2026-08-27: 4.56 GB → ~1.4 GB.
#
# It also keeps this layer keyed on the manifests and lockfile alone, so editing
# app source does not re-run the 1.2 GB deploy — which matters because the build
# cache competes for the same constrained disk as the images (item #246).
# renovate-matured: 20261221030415
FROM node:26.14.0-alpine3.23@sha256:b8c56f4bf34a261b6f580d6b0bc56cee3bd0271208a8457935d47d5778b411cc AS deps

# glibc compatibility — required by some native Node modules (ioredis, etc.)
RUN apk add --no-cache gcompat

WORKDIR /app

# Copy workspace manifests so pnpm can resolve the workspace graph.
# The design-system source is copied in full (not just its manifest) because
# pnpm deploy --prod materializes @mcm/design-system into the standalone
# node_modules (feature 015).
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .pnpmfile.cjs ./
COPY frontend/mcm-app/package.json ./frontend/mcm-app/
# Same provisioning as the builder stage (see there).
COPY scripts/install-pnpm.sh /build-scripts/install-pnpm.sh
RUN sh /build-scripts/install-pnpm.sh
# server.js and its plain-CommonJS security-header builder (feature 032) are
# copied into the PACKAGE directory, not the image root: `pnpm deploy` carries
# the package's own files across, which is how they arrive at /app/runtime.
COPY frontend/mcm-app/server.js ./frontend/mcm-app/
COPY frontend/mcm-app/web-security-headers.js ./frontend/mcm-app/
COPY packages/design-system/ ./packages/design-system/

# npm stays intact in THIS stage: the root package.json preinstall runs
# `npx --yes only-allow pnpm`, so npx must exist for the install to succeed. The
# CVE removal belongs in the runner, which is the stage that actually ships.
# Prune the deployed tree to what the runtime can reach (item #249). `--prod` keeps ~1600 packages
# (~900 MB) because they ARE dependencies of mcm-app — but they are dependencies of the WEB BUNDLE,
# which Metro already compiled into dist/ in the builder stage. The runtime process is
# `node server.js`, and a traced run of the full web E2E suite plus a sweep of every route the app
# serves touched 76 of them, every one inside the closure the script walks from `express`,
# `expo-server` and `openai`. It runs HERE, in the stage whose only output is /app/runtime, so the
# removal is a smaller COPY into the runner rather than a delete layered on top of a fat one.
# The script imports scripts/lib/argv-contract.mjs (item #500 — it DELETES, so an unrecognised
# argument must be refused rather than left running the default). The import resolves relative
# to the script, so the lib has to travel with it or the build fails on a missing module.
COPY scripts/prune-bff-runtime-modules.mjs /build-scripts/prune-bff-runtime-modules.mjs
COPY scripts/lib/argv-contract.mjs /build-scripts/lib/argv-contract.mjs
RUN pnpm install --frozen-lockfile && \
    pnpm deploy --filter=mcm-app --prod --legacy /app/runtime && \
    node /build-scripts/prune-bff-runtime-modules.mjs --apply /app/runtime

# ── Stage 3: Production runtime ───────────────────────────────────────────────
# Receives artifacts only. No package manager runs here and none is needed —
# the runtime is `node server.js`.
# renovate-matured: 20261221030415
FROM node:26.14.0-alpine3.23@sha256:b8c56f4bf34a261b6f580d6b0bc56cee3bd0271208a8457935d47d5778b411cc AS runner

# Three things in one layer, all of which must precede the COPYs below:
#   • gcompat — glibc compatibility for native Node modules (ioredis, etc.).
#   • Remove the bundled npm. It ships its own `tar` < 7.5.19, carrying the
#     fixable CRITICAL CVE-2026-59873 (node-tar gzip-bomb DoS) that fails the
#     cd-deploy Trivy gate (`--severity CRITICAL --ignore-unfixed`). Removing it
#     eliminates the vulnerable code outright — a real fix, not a suppression.
#     Re-check on every Node bump whether the bundled npm's tar carries the fix
#     before dropping this; remove until the upstream manager does. The pnpm
#     half of the old removal is structural: pnpm is installed only in the
#     builder and deps stages, never in this one.
#   • Create mcm, so the COPYs below can set ownership as they write.
RUN apk add --no-cache gcompat && \
    rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx && \
    addgroup -S mcm && adduser -S mcm -G mcm

# --chown on the COPY, never `chown -R` afterwards. A layer records a whole
# changed file rather than a metadata delta, so re-owning the tree in a separate
# RUN stored a second full copy of it — a 1.33 GB layer contributing no new
# content, and enough to fail `exporting layers` on a full disk (item #244).
#
# WORKDIR comes AFTER these, and both destinations are absolute: WORKDIR creates
# the directory as root, and --chown then applies only to what is copied INTO an
# already-existing destination. Setting the workdir first left /app/runtime
# itself owned by root — measured, and a real behavioural difference from the
# chown -R it replaces, not a cosmetic one.
COPY --from=deps    --chown=mcm:mcm /app/runtime         /app/runtime
COPY --from=builder --chown=mcm:mcm /app/standalone/dist /app/runtime/dist

WORKDIR /app/runtime

# Drop to a non-root user before running the server (defense-in-depth; feature
# 034). The server only reads /app/runtime and logs to stdout — no writable
# runtime path needed.
USER mcm

EXPOSE 3000

ENV NODE_ENV=production
ENV PORT=3000

CMD ["node", "server.js"]
