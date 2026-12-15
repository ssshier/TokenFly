FROM node:24-alpine

WORKDIR /app

COPY package.json package-lock.json ./
ARG NPM_CONFIG_REGISTRY
RUN npm ci --omit=dev --ignore-scripts

COPY apps/relay ./apps/relay
COPY packages/protocol ./packages/protocol
COPY packages/theme ./packages/theme

ENV TOKENFLY_RELAY_HOST=0.0.0.0
ENV TOKENFLY_RELAY_PORT=8789
ENV TOKENFLY_RELAY_DATA_DIR=/data/relay

RUN mkdir -p /data/relay && chown -R node:node /data/relay /app

USER node

EXPOSE 8789

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.TOKENFLY_RELAY_PORT || 8789) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/relay/src/authenticated-cli.ts"]
