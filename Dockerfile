# syntax=docker/dockerfile:1

# ---- Build: install all dependencies, build the app, then drop dev dependencies
# The full image already has python3, make and g++, which node-gyp needs for better-sqlite3.
FROM node:22-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY . .
ARG APP_VERSION=dev
ARG APP_BUILD=
ARG APP_BUILT=
ENV APP_VERSION=${APP_VERSION} APP_BUILD=${APP_BUILD} APP_BUILT=${APP_BUILT}
RUN npm run build && npm prune --omit=dev

# ---- Runtime: only what the server needs
FROM node:22-bookworm-slim AS runtime
# Debian's security updates since the base image was made (#99). CI checks that none is pending,
# and passes the day and the date of Debian's security index as APT_REFRESH, so this step runs again
# when a security update is out and is not taken from a cache.
ARG APT_REFRESH=none
RUN echo "updates as of ${APT_REFRESH}" && apt-get update && apt-get -y upgrade && rm -rf /var/lib/apt/lists/*
ARG APP_VERSION=dev
# The commit and day of this build (#153), shown beside the version in the app and in /health.
ARG APP_BUILD=
ARG APP_BUILT=
LABEL org.opencontainers.image.source="https://github.com/jurispuce/mcp-audit" \
	org.opencontainers.image.description="Audit planning and running app with an MCP server" \
	org.opencontainers.image.version="${APP_VERSION}" \
	org.opencontainers.image.revision="${APP_BUILD}"
ENV NODE_ENV=production \
	APP_VERSION=${APP_VERSION} \
	APP_BUILD=${APP_BUILD} \
	APP_BUILT=${APP_BUILT} \
	HOST=0.0.0.0 \
	PORT=3000 \
	DATA_DIR=/data \
	MIGRATIONS_DIR=/app/drizzle
WORKDIR /app
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/server.js /app/server-env.js ./
COPY --from=build --chown=node:node /app/drizzle ./drizzle
COPY --from=build --chown=node:node /app/scripts ./scripts
COPY --from=build --chown=node:node /app/seed ./seed
# Report templates the render functions fill (audit plan, post-event report, findings report).
COPY --from=build --chown=node:node /app/skills ./skills
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server.js"]
