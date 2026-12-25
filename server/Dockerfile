FROM tarantool/tarantool:3.9.0 AS deps
WORKDIR /build
# 编译依赖都在 Ubuntu main，保留系统更新与安全更新源。
RUN sed -i -n -E 's/^(deb [^ ]+ [^ ]+) main .*/\1 main/p' /etc/apt/sources.list \
    && apt-get -o Dir::Etc::sourceparts=- update \
    && apt-get install -y --no-install-recommends gcc libc6-dev unzip
RUN tt rocks install http 1.9.1

FROM tarantool/tarantool:3.9.0
WORKDIR /work
COPY --from=deps /build/.rocks/ .rocks/
COPY server/init.lua server/apps.lua ./
COPY server/core/ core/
COPY server/sdk/ sdk/
