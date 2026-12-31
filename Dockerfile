# syntax=docker/dockerfile:1

# --- build stage: compile TypeScript, keep only production deps -------------
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.build.json ./
# --ignore-scripts: the package's `prepare` script runs the TypeScript build,
# and this stage installs dependencies BEFORE copying src/ — so `prepare` would
# run against an empty source tree and fail. The build is run explicitly below.
RUN npm ci --ignore-scripts
COPY src ./src
# The build copies the browser assets (src/titan/ui-client.js and .css)
# into dist/ itself — `tsc` compiles TypeScript and copies nothing else —
# so the copy script has to be in the tree the build runs in.
COPY scripts ./scripts
# The OpenAPI document: the service serves it at /openapi.yaml, so a
# running instance carries its own contract.
COPY docs/openapi.yaml ./docs/openapi.yaml
RUN npm run build && npm prune --omit=dev

# --- runtime stage: minimal image, non-root, index in /data -----------------
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
LABEL org.opencontainers.image.title="cfr-free" \
      org.opencontainers.image.description="Local search of U.S. federal regulations (CFR): MCP server, CLI and HTTP API" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.source="https://github.com/SureForgeTech/sureforge-cfr"

# Keep the runtime on the FIXED Alpine packages of the branch the base image
# carries. The base image is Alpine 3.25 (alpine-minirootfs-3.25.1), and the
# 3.25 branch shipped these fixes AFTER that minirootfs was cut, so the base
# image still carries the vulnerable versions and the pins below are what
# upgrade the image onto the patched ones:
#   busybox 1.38.0-r13 (CVE-2026-140044, CVE-2026-38753, CVE-2026-38755,
#                        CVE-2025-60876, CVE-2026-124747)
#   musl    1.2.6-r9    (OVE-20261229-0001, with musl-utils alongside it)
#   openssl 3.5.10-r0  (libcrypto3 and libssl3, the 3.25 branch's version)
RUN apk add --no-cache \
    'busybox>=1.38.0-r13' 'busybox-binsh>=1.38.0-r13' 'ssl_client>=1.38.0-r13' \
    'musl>=1.2.6-r9' 'musl-utils>=1.2.6-r9' \
    'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0'
RUN addgroup -S cfr && adduser -S -G cfr cfr
WORKDIR /app
ENV NODE_ENV=production \
    CFR_INDEX_PATH=/data/index.sqlite \
    CFR_HOST=0.0.0.0 \
    CFR_ALLOW_REMOTE=1
COPY --from=build --chown=cfr:cfr /app/dist ./dist
COPY --from=build --chown=cfr:cfr /app/node_modules ./node_modules
COPY --from=build --chown=cfr:cfr /app/package.json ./package.json
# The OpenAPI document, served at /openapi.yaml.
COPY --from=build --chown=cfr:cfr /app/docs/openapi.yaml ./docs/openapi.yaml
RUN mkdir -p /data && chown cfr:cfr /data
USER cfr

# Liveness probe; mirrors the healthcheck in docker-compose.yml exactly.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD node -e "fetch('http://127.0.0.1:8787/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

VOLUME /data
EXPOSE 8787

# The container binds 0.0.0.0 with the remote opt-in set, and that is a
# CONTAINER-NETWORKING requirement, not an exposure decision: a process bound
# to the container's own 127.0.0.1 cannot be reached through a published
# port, so the EXPOSURE GATE is the host-side published port.
#
# The documented default for that port is loopback — `-p 127.0.0.1:8787:8787`
# in the README and in docker-compose.yml — and publishing on every interface
# (`-p 8787:8787`) is the opt-in. The API has NO authentication, so an
# exposed port needs a reverse proxy with auth in front of it. Outside Docker
# the CLI still defaults to 127.0.0.1 with the opt-in required.
ENTRYPOINT ["node", "dist/cli.js"]
CMD ["serve"]
