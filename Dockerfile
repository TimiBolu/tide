# syntax=docker/dockerfile:1
# Official Tide Compiler & Toolchain Builder Image (linux/amd64 + linux/arm64)
# Usage: FROM ghcr.io/timibolu/tide:latest AS builder

FROM oven/bun:1-debian

ARG TARGETARCH
ARG ODIN_VERSION=dev-2026-12

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        clang \
        curl \
        git \
        libcurl4-openssl-dev \
        lld \
        openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /etc/ssh \
    && ssh-keyscan -t ed25519,rsa github.com >> /etc/ssh/ssh_known_hosts 2>/dev/null || true

# Install prebuilt Odin compiler for TARGETARCH (amd64 / arm64)
RUN mkdir -p /opt/odin \
    && curl -fsSL "https://github.com/odin-lang/Odin/releases/download/${ODIN_VERSION}/odin-linux-${TARGETARCH}-${ODIN_VERSION}.tar.gz" \
       | tar -xz --strip-components=1 -C /opt/odin \
    && ln -sf /opt/odin/odin /usr/local/bin/odin

ENV ODIN_ROOT=/opt/odin

# Install Tide compiler, standard library, and native runtime packages
WORKDIR /opt/tide
COPY package.json ./
COPY src/ ./src/
COPY std/ ./std/
COPY runtime/ ./runtime/

RUN printf '#!/bin/sh\nexec bun /opt/tide/src/cli.ts "$@"\n' > /usr/local/bin/tide \
    && printf '#!/bin/sh\nexec bun /opt/tide/src/lsp.ts "$@"\n' > /usr/local/bin/tide-lsp \
    && chmod +x /usr/local/bin/tide /usr/local/bin/tide-lsp \
    && odin version \
    && tide --help >/dev/null

WORKDIR /workspace
CMD ["tide", "--help"]
