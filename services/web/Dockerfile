FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /opt/forge
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json tsconfig.json ./
COPY services/api/package.json ./services/api/
COPY services/controller/package.json ./services/controller/
COPY services/dispatcher/package.json ./services/dispatcher/
COPY services/logs/package.json ./services/logs/
COPY services/runner/package.json ./services/runner/
COPY services/web/package.json ./services/web/
COPY services/worker/package.json ./services/worker/
RUN npm ci --ignore-scripts --no-fund --no-audit
COPY lib ./lib
COPY fixtures ./fixtures
COPY scripts ./scripts
COPY db ./db
COPY services/web ./services/web
RUN npm run build -w @forge/web && npm prune --omit=dev --ignore-scripts --no-audit --no-fund
RUN rm -rf services/web/.next/cache

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS runtime
WORKDIR /opt/forge
ENV NODE_ENV=production BIND=0.0.0.0 NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /opt/forge /opt/forge
USER node
CMD ["node","node_modules/next/dist/bin/next","start","services/web","-H","0.0.0.0","-p","3000"]
