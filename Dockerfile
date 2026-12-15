# syntax=docker/dockerfile:1
#
# The web app and its backend in one image, for amd64 and arm64.
#
# Dependencies are plain JavaScript, so they are installed once on the build
# machine and copied into both. The final stage runs no commands, which means
# cross-building needs no emulator.

FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
RUN mkdir /data

FROM node:24-alpine
ENV NODE_ENV=production DATA_DIR=/data PORT=8787
WORKDIR /app

# --chmod because a checkout on a network share can arrive as owner-only, which
# would leave the unprivileged user below unable to read the app.
COPY --from=build --chmod=755 /app/node_modules ./node_modules
COPY --chmod=755 package.json ./
COPY --chmod=755 core ./core
COPY --chmod=755 server ./server
COPY --chmod=755 ui ./ui
# A new named volume takes its ownership from this directory.
COPY --from=build --chown=1000:1000 /data /data

USER node
VOLUME /data
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "server/index.js"]
