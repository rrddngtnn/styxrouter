# syntax=docker/dockerfile:1

# 1) Build the panel (static SPA bundle)
FROM oven/bun:1.4.3-debian AS panel
WORKDIR /build
COPY package.json bun.lock ./
COPY apps/panel/package.json ./apps/panel/package.json
COPY apps/server/package.json ./apps/server/package.json
RUN bun install --frozen-lockfile --ignore-scripts
COPY apps/panel/ ./apps/panel/
COPY apps/server/src/shared/utils/desktopRoutes.ts ./apps/server/src/shared/utils/desktopRoutes.ts
RUN bun run panel:build

# 2) Production dependencies from the workspace root lockfile
FROM oven/bun:1.4.3-debian AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY apps/panel/package.json ./apps/panel/package.json
COPY apps/server/package.json ./apps/server/package.json
RUN bun install --production --frozen-lockfile --ignore-scripts

# 3) Runtime
FROM oven/bun:1.4.3-debian
# Application release identity, independent of the pinned Bun runtime version.
ARG STYX_VERSION=dev
ARG STYX_REVISION=unknown
ARG STYX_CREATED=unknown
LABEL org.opencontainers.image.title="StyxRouter" \
      org.opencontainers.image.version="${STYX_VERSION}" \
      org.opencontainers.image.revision="${STYX_REVISION}" \
      org.opencontainers.image.source="https://github.com/rrddngtnn/styxrouter" \
      org.opencontainers.image.created="${STYX_CREATED}" \
      org.opencontainers.image.licenses="LicenseRef-StyxRouter-ThirdParty-Notices"
ENV STYX_VERSION=${STYX_VERSION} \
    STYX_REVISION=${STYX_REVISION} \
    NODE_ENV=production \
    PORT=20128 \
    DATA_DIR=/data
# Set ownership on copy. A recursive chown in the last layer would copy
# the entire production dependency tree into the published image twice.
RUN mkdir -p /data /app/apps/server && chown bun:bun /data /app /app/apps /app/apps/server
WORKDIR /app/apps/server
COPY --from=deps --chown=bun:bun /app/node_modules /app/node_modules
COPY --from=deps --chown=bun:bun /app/apps/server/node_modules ./node_modules
COPY --chown=bun:bun apps/server/ ./
# Preserve root lineage and every retained legal/asset notice in the artifact.
COPY --chown=bun:bun LICENSE CREDITS.md /app/
COPY --chown=bun:bun docs/notices/augment-sdk-MIT.txt /app/notices/augment-sdk-MIT.txt
COPY --chown=bun:bun apps/panel/src/components/provider-icon-NOTICE.md /app/notices/provider-icon-NOTICE.md
COPY --from=panel --chown=bun:bun /build/apps/panel/dist ./panel
USER bun
VOLUME /data
EXPOSE 20128
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||20128)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "server/styx.ts"]
