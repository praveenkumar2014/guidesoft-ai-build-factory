FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4104

COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/backend ./backend
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/encore.app ./encore.app
COPY --from=builder /app/infra.config.json ./infra.config.json

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 4104
CMD ["npx", "tsx", "backend/server.ts"]
