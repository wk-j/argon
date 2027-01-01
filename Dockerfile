# Base images are pinned, and there is no syntax line, so a build asks no
# registry anything. `make base` moves the pins to the newest images.

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
COPY web/vendor/ vendor/
RUN --mount=type=cache,target=/root/.npm npm ci
COPY web/ ./
RUN npm run build

# One program is both the server and the CLI. Its archives for every system are
# built first, and the server is taken from the one for this system.
FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY cmd/ cmd/
COPY internal/ internal/
COPY scripts/build-cli.sh scripts/
COPY web/embed.go web/
COPY --from=web /src/web/dist web/dist
ARG VERSION=0.1.0
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    scripts/build-cli.sh "$VERSION" /out/cli && tar -xzf "/out/cli/argon_linux_$(go env GOARCH).tar.gz" -C /out argon

FROM alpine:3.21@sha256:bc21487101ae47172509130ee1092cc273a831968d64b617776d1f69c81e42ab
# Fixes that the newest base image does not have yet. Remove them once `make base` brings an image that does.
RUN apk add --no-cache 'busybox>=1.37.0-r15' 'zlib>=1.4-r0'
RUN adduser -D -u 10001 argon && mkdir -p /data && chown argon:argon /data
COPY --link --from=build /out/cli /app/cli
COPY --link --from=build /out/argon /usr/local/bin/argon
ENV ARGON_HOME=/data
USER argon
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=250ms CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
ENTRYPOINT ["argon"]
CMD ["serve"]
