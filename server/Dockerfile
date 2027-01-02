# 基础镜像固定到同一 RepoDigest；升级时同步 run-container.sh 与 docs/developing.md。
FROM node:22-slim AS web-builder
WORKDIR /build/client
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY client/package.json client/package-lock.json ./
RUN npm ci --ignore-scripts
COPY client/ ./
RUN npm run build:web && mv /build/server/web /web

FROM tarantool/tarantool:3.9.0@sha256:e65502842723a7bad0c7a4c233ba2fed24cd94f90428a0d9882e170bec16fb5e AS deps
WORKDIR /build
# 编译依赖都在 Ubuntu main，保留系统更新与安全更新源。
RUN sed -i -n -E 's/^(deb [^ ]+ [^ ]+) main .*/\1 main/p' /etc/apt/sources.list \
    && apt-get -o Dir::Etc::sourceparts=- update \
    && apt-get install -y --no-install-recommends gcc libc6-dev
# 从固定标签的官方源码构建 http rock，不依赖 rocks.tarantool.org 的索引与可用性。
RUN curl -fsSL --retry 3 -o /tmp/http.tar.gz https://github.com/tarantool/http/archive/refs/tags/1.9.1.tar.gz \
    && echo "121aaa4c5b54ace041c0f537586f514b635b17af485efaac81cf0bb26ae072de  /tmp/http.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/http.tar.gz -C /tmp \
    && cd /tmp/http-1.9.1 \
    && tt rocks make --tree=/build/.rocks

FROM tarantool/tarantool:3.9.0@sha256:e65502842723a7bad0c7a4c233ba2fed24cd94f90428a0d9882e170bec16fb5e
LABEL org.opencontainers.image.title="TraaAuth" \
      org.opencontainers.image.description="开源、自托管、完全可编辑的高性能在线软件授权系统" \
      org.opencontainers.image.source="https://github.com/abrck/TraaAuth" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
WORKDIR /work
COPY --from=deps /build/.rocks/ .rocks/
COPY server/src/ ./
COPY server/templates/ ./templates/
COPY --from=web-builder /web/ ./web/
ENV TRAAUTH_HOST=0.0.0.0 \
    TRAAUTH_PORT=8080 \
    TRAAUTH_PUBLIC_HOST=0.0.0.0 \
    TRAAUTH_PUBLIC_PORT=8081 \
    TRAAUTH_DATA=/data \
    LUA_PATH="/work/.rocks/share/tarantool/?.lua;;" \
    LUA_CPATH="/work/.rocks/lib/tarantool/?.so;;"
EXPOSE 8080 8081
HEALTHCHECK --interval=15s --timeout=10s --start-period=5s --retries=3 \
    CMD curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:${TRAAUTH_PUBLIC_PORT}/health && curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:${TRAAUTH_PORT}/health
ENTRYPOINT ["env", "-u", "TT_INSTANCE_NAME", "-u", "TT_CONFIG", "tarantool", "init.lua"]
