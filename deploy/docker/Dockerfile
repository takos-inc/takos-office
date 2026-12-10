FROM oven/bun:1.3.14-alpine AS builder

WORKDIR /app

COPY package.json bun.lock tsconfig.json tokens.css ./
RUN bun install --frozen-lockfile

COPY app ./app
COPY scripts ./scripts

RUN bun run build

FROM oven/bun:1.3.14-alpine

WORKDIR /app

COPY --from=builder /app/dist/worker.js ./dist/worker.js
COPY --from=builder /app/scripts/serve-worker.ts ./scripts/serve-worker.ts

RUN chown -R bun:bun /app

USER bun

ENV HOST=0.0.0.0 \
    PORT=8787 \
    TAKOS_NATIVE_RENDERING=0

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD bun -e 'fetch("http://127.0.0.1:" + (process.env.PORT || 8787) + "/healthz").then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'

CMD ["bun", "run", "scripts/serve-worker.ts"]
