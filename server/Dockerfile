FROM tarantool/tarantool:3.9.0 AS deps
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

FROM tarantool/tarantool:3.9.0
WORKDIR /work
COPY --from=deps /build/.rocks/ .rocks/
COPY server/src/ ./
COPY sdk/ sdk/
