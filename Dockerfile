# syntax=docker/dockerfile:1.7
FROM rust:1.93-bookworm AS rust-builder
WORKDIR /src
COPY Cargo.toml Cargo.lock rust-toolchain.toml ./
COPY crates ./crates
RUN cargo build --locked --release -p ono-cli
RUN cargo install wasm-bindgen-cli --version 0.2.127 --locked
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends clang \
    && rm -rf /var/lib/apt/lists/*
RUN rustup target add wasm32-unknown-unknown
RUN cargo build --locked --release -p ono-wasm --target wasm32-unknown-unknown
RUN wasm-bindgen --target web --typescript --out-dir /wasm --out-name ono_wasm \
    target/wasm32-unknown-unknown/release/ono_wasm.wasm

FROM node:24.15.0-bookworm-slim AS web-builder
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY --from=rust-builder /wasm ./apps/web/src/ono-wasm
RUN pnpm install --frozen-lockfile
RUN pnpm build

FROM caddy:2.10-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web-builder /src/apps/web/dist /srv
USER 1000:1000

FROM debian:bookworm-slim AS native
COPY --from=rust-builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY --from=rust-builder /src/target/release/ono /usr/local/bin/ono
RUN useradd --system --uid 10001 --home /var/lib/ono ono \
    && install -d -o ono -g ono -m 0700 /var/lib/ono/content
USER 10001:10001
ENTRYPOINT ["ono"]
