# VN TICKETS & EVENTS — imagem de produção (Next.js standalone + worker da outbox)
#
# Base glibc (bookworm-slim): o motor nativo do Prisma e @node-rs/argon2 resolvem o binário
# correto para a plataforma do contentor durante `npm ci`/`prisma generate`.
# Node 24 LTS em produção (o desenvolvimento local pode usar outra versão — ver docs/DEPLOYMENT.md).

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------- dependências ----------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

# ---------- build ----------
FROM deps AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN npx prisma generate \
  && npm run build \
  && npm run build:worker

# ---------- migrações (one-shot: `docker compose --profile app run --rm migrate`) ----------
FROM build AS migrate
ENV NODE_ENV=production
USER node
CMD ["npx", "prisma", "migrate", "deploy"]

# ---------- runtime ----------
FROM ${NODE_IMAGE} AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
# Motor e cliente Prisma gerados para esta plataforma (o tracing do standalone nem sempre os inclui).
COPY --from=build --chown=node:node /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build --chown=node:node /app/node_modules/@prisma ./node_modules/@prisma
# Worker da outbox (bundle CJS autónomo; só o Prisma fica externo — usa o cliente/motor acima).
COPY --from=build --chown=node:node /app/scripts/dist ./scripts/dist

USER node
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.js"]
