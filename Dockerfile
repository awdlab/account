# stage 1: build the Angular SSR app
FROM mirror.gcr.io/library/node:24-slim AS builder
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# stage 2: run the SSR server. The server bundle is self-contained except the external deps.
FROM mirror.gcr.io/library/node:24-slim
WORKDIR /app
# keep in sync with package.json (externalDependencies in angular.json)
RUN npm install --no-save --omit=dev supertokens-node@21.1.2 @tursodatabase/database@0.8.4
COPY --from=builder /app/dist/account ./
ENV NODE_ENV=production
ENV PORT=80
ENV DB_PATH=/data/account.db
VOLUME /data
CMD ["node", "server/server.mjs"]
EXPOSE 80
