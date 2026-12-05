FROM node:24-slim AS base
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
RUN corepack enable && corepack prepare pnpm@9.15.9 --activate
WORKDIR /app

FROM base AS build
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/standing-core/package.json packages/standing-core/tsconfig.json packages/standing-core/
COPY packages/standing-indexer/package.json packages/standing-indexer/tsconfig.json packages/standing-indexer/
COPY packages/standing-api/package.json packages/standing-api/tsconfig.json packages/standing-api/
COPY packages/standing-guard/package.json packages/standing-guard/tsconfig.json packages/standing-guard/
COPY packages/standing-sim/package.json packages/standing-sim/tsconfig.json packages/standing-sim/
COPY apps/standing-web/package.json apps/standing-web/tsconfig.json apps/standing-web/
RUN pnpm install --frozen-lockfile
COPY packages/standing-core/src packages/standing-core/src
COPY packages/standing-indexer/src packages/standing-indexer/src
COPY packages/standing-api/src packages/standing-api/src
RUN pnpm --filter @standing/core build && pnpm --filter @standing/indexer build && pnpm --filter @standing/api build

FROM base AS runtime
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4000
COPY --from=build /app/package.json /app/pnpm-lock.yaml /app/pnpm-workspace.yaml ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/standing-core/package.json ./packages/standing-core/
COPY --from=build /app/packages/standing-core/dist ./packages/standing-core/dist
COPY --from=build /app/packages/standing-core/node_modules ./packages/standing-core/node_modules
COPY --from=build /app/packages/standing-indexer/package.json ./packages/standing-indexer/
COPY --from=build /app/packages/standing-indexer/dist ./packages/standing-indexer/dist
COPY --from=build /app/packages/standing-indexer/node_modules ./packages/standing-indexer/node_modules
COPY --from=build /app/packages/standing-api/package.json ./packages/standing-api/
COPY --from=build /app/packages/standing-api/dist ./packages/standing-api/dist
COPY --from=build /app/packages/standing-api/node_modules ./packages/standing-api/node_modules
COPY scripts/start-backend.sh ./scripts/start-backend.sh
RUN chmod +x ./scripts/start-backend.sh
EXPOSE 4000
CMD ["./scripts/start-backend.sh"]
