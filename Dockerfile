ARG ALPINE_VERSION=3.24

FROM --platform=$BUILDPLATFORM alpine:${ALPINE_VERSION} AS web-builder
RUN apk add --no-cache nodejs npm
WORKDIR /app/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
COPY shared/ /app/shared/
RUN npm run build

FROM alpine:${ALPINE_VERSION} AS builder
ARG VERSION=dev
RUN apk add --no-cache nodejs npm python3 make g++
WORKDIR /app/code
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM alpine:${ALPINE_VERSION}
ARG CREATED
ARG COMMIT
ARG VERSION=dev
LABEL org.opencontainers.image.authors="on195594" \
      org.opencontainers.image.created="${CREATED}" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.url="https://github.com/on195594/meemo" \
      org.opencontainers.image.documentation="https://github.com/on195594/meemo/blob/master/README.md" \
      org.opencontainers.image.source="https://github.com/on195594/meemo" \
      org.opencontainers.image.title="Meemo" \
      org.opencontainers.image.description="Personal notes, ideas, links, and tasks"

RUN apk add --no-cache nodejs \
    && mkdir -p /app/code /app/data/storage \
    && chown -R 1000:1000 /app
WORKDIR /app/code
COPY --from=builder --chown=1000:1000 /app/code/node_modules/ node_modules/
COPY --from=web-builder --chown=1000:1000 /app/web/dist/ public/
COPY --chown=1000:1000 src/ src/
COPY --chown=1000:1000 shared/ shared/
COPY --chown=1000:1000 app.ts package.json start.sh ./
COPY --chown=1000:1000 scripts/gc-attachments.ts scripts/

ENV PORT=3000 \
    BIND_ADDRESS=0.0.0.0 \
    APP_ORIGIN=http://localhost:3000 \
    MONGODB_URL=mongodb://mongodb:27017/meemo \
    ATTACHMENT_DIR=/app/data/storage \
    NODE_ENV=production

EXPOSE 3000
USER 1000:1000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/api/health/ready" || exit 1
CMD ["./start.sh"]
