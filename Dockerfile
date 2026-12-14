# stage 1: build the Angular SSR app
FROM node:24-slim AS builder
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# stage 2: run the SSR server. The server bundle is self-contained except supertokens-node.
FROM node:24-slim
WORKDIR /app
# keep in sync with package.json (externalDependencies in angular.json)
RUN npm install --no-save --omit=dev supertokens-node@21.1.2
COPY --from=builder /app/dist/account ./
ENV NODE_ENV=production
ENV PORT=80
CMD ["node", "server/server.mjs"]
EXPOSE 80
