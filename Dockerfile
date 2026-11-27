# syntax=docker/dockerfile:1
# One image runs three jobs: the app (default), `node dist/migrate.js` and `node dist/seed.js`.

ARG NODE_IMAGE=node:24-alpine

# ---- install all dependencies (cached until a package.json or the lockfile changes)
FROM ${NODE_IMAGE} AS deps
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci --no-audit --no-fund

# ---- build the web app (Vite) and bundle the server (esbuild)
FROM deps AS build
COPY . .
RUN npm run build

# ---- production dependencies of the server only
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /src
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm ci --omit=dev --no-audit --no-fund --workspace @hha/server --include-workspace-root=false

# ---- runtime
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=8080 \
    UPLOAD_DIR=/data/uploads
WORKDIR /app
RUN apk add --no-cache tini \
 && mkdir -p /data/uploads \
 && chown node:node /data/uploads
COPY --from=prod-deps /src/node_modules ./node_modules
COPY --from=build /src/apps/server/dist ./dist
COPY --from=build /src/apps/server/migrations ./migrations
COPY --from=build /src/apps/web/dist ./public
COPY --from=build /src/apps/server/package.json ./package.json
COPY --from=build /src/tools/audit-verifier.html /src/tools/verify-audit.mjs ./tools/
# `docker compose exec app verify-audit --db`
RUN printf '#!/bin/sh\nexec node /app/dist/verify-audit.js "$@"\n' > /usr/local/bin/verify-audit \
 && chmod +x /usr/local/bin/verify-audit
# `docker compose exec app reset-two-factor <username>`: for an admin who cannot get in.
RUN printf '#!/bin/sh\nexec node /app/dist/reset-two-factor.js "$@"\n' > /usr/local/bin/reset-two-factor \
 && chmod +x /usr/local/bin/reset-two-factor
USER node
EXPOSE 8080
VOLUME ["/data/uploads"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "--enable-source-maps", "dist/server.js"]
