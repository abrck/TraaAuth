FROM tarantool/tarantool:3.9.0 AS http
WORKDIR /build
# 编译依赖都在 Ubuntu main，保留系统更新与安全更新源。
RUN sed -i -n -E 's/^(deb [^ ]+ [^ ]+) main .*/\1 main/p' /etc/apt/sources.list \
    && apt-get -o Dir::Etc::sourceparts=- update \
    && apt-get install -y --no-install-recommends gcc libc6-dev
COPY server/install-http.sh .
RUN LUAJIT_INCLUDE=/usr/include/tarantool sh install-http.sh && rm .deps/*.tgz

FROM node:22-bookworm-slim AS ui
WORKDIR /ui
COPY server/ui/package.json server/ui/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY shared/ /shared/
COPY server/ui/ ./
RUN npm run build

FROM tarantool/tarantool:3.9.0
WORKDIR /work
COPY --from=http /build/.deps/ .deps/
COPY --from=ui /ui/dist/ ui/dist/
COPY server/init.lua server/apps.lua ./
COPY server/core/ core/
COPY server/sdk/ sdk/
COPY server/examples/ examples/
