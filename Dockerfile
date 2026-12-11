# syntax=docker/dockerfile:1

# Production image of the Met Club API. The container runs pending Prisma
# migrations, then starts the API on $PORT (5000). Uploaded files live in
# /app/uploads, which must be a volume so they survive a new container.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---- build: compile TypeScript with the generated Prisma client ----
FROM ${NODE_IMAGE} AS build
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
# prisma.config.ts reads DATABASE_URL even for generate; nothing connects to it.
ENV DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime: production dependencies, the bundle and static assets ----
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=5000
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build npm ci --omit=dev \
    && npm cache clean --force
COPY --from=build /app/api ./api
COPY public ./public
# The app's files stay root-owned and read-only; only uploads is writable.
RUN mkdir -p uploads && chown node:node uploads
USER node
EXPOSE 5000
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5000)+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && exec node api/server.js"]
