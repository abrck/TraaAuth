#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ "${1:-}" = --built ]; then
    image=${TRAAUTH_IMAGE:?}
    shift
else
    if [ ! -d .rocks ]; then
        for tool in tt curl sha256sum tar; do
            command -v "$tool" >/dev/null || {
                echo "直接挂载源码需要 $tool、C 编译器和 Tarantool 开发头文件。" >&2
                exit 1
            }
        done
        here=$(pwd -P)
        rock=$(mktemp -d)
        trap 'rm -rf -- "$rock"' EXIT
        echo '正在从固定标签源码构建 http rock 到 server/.rocks…'
        curl -fsSL --retry 3 -o "$rock/http.tar.gz" \
            https://github.com/tarantool/http/archive/refs/tags/1.9.1.tar.gz
        echo "121aaa4c5b54ace041c0f537586f514b635b17af485efaac81cf0bb26ae072de  $rock/http.tar.gz" |
            sha256sum -c -
        tar -xzf "$rock/http.tar.gz" -C "$rock"
        (cd "$rock/http-1.9.1" && tt rocks make --tree="$here/.rocks")
        rm -rf -- "$rock"
        trap - EXIT
    fi
    image=tarantool/tarantool:3.9.0@sha256:e65502842723a7bad0c7a4c233ba2fed24cd94f90428a0d9882e170bec16fb5e
    set -- -v "$PWD/src/infra:/work/infra:ro" -v "$PWD/src/storage:/work/storage:ro" \
        -v "$PWD/src/engine:/work/engine:ro" -v "$PWD/src/realtime:/work/realtime:ro" \
        -v "$PWD/src/admin:/work/admin:ro" -v "$PWD/src/api:/work/api:ro" \
        -v "$PWD/src/init.lua:/work/init.lua:ro" -v "$PWD/.rocks:/work/.rocks:ro"
fi
set -- "$@" -p "${TRAAUTH_PUBLIC_BIND:-127.0.0.1}:${TRAAUTH_PUBLIC_PORT:-8081}:8081" -e TRAAUTH_PUBLIC_HOST=0.0.0.0
for directory in templates templates/ui templates/backend; do
    if [ -L "$directory" ] || [ ! -d "$directory" ]; then
        echo "请检查模板目录 $directory" >&2
        exit 1
    fi
done
if [ -L templates/config.lua ] || [ ! -f templates/config.lua ]; then
    echo "请检查模板文件 templates/config.lua" >&2
    exit 1
fi
health='curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:8081/health && curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:8080/health'
set -- "$@" -p "${TRAAUTH_BIND:-127.0.0.1}:${TRAAUTH_PORT:-8080}:8080" \
    -e TRAAUTH_ADMIN_USER -e TRAAUTH_ADMIN_PASS -e TRAAUTH_ADMIN_PASS_FILE -e TRAAUTH_SETUP_TOKEN
if [ -d "$PWD/web" ] && [ -f "$PWD/web/index.html" ]; then
    set -- "$@" -v "$PWD/web:/work/web:ro"
fi
data=${TRAAUTH_DATA:-$PWD/data}
mkdir -p "$data" "$PWD/resources"
data=$(cd "$data" && pwd -P)
exec docker run --rm --name "${TRAAUTH_CONTAINER:-traaauth}" --entrypoint env \
    --ulimit "nofile=${TRAAUTH_NOFILE:-65536}" \
    --user "${TRAAUTH_USER:-$(id -u):$(id -g)}" "$@" \
    --health-cmd="$health" \
    --health-interval=15s --health-start-period=5s --health-timeout=10s --health-retries=3 \
    -e TRAAUTH_TRUSTED_PROXY -e TRAAUTH_HOST=0.0.0.0 -e TRAAUTH_DATA=/data \
    -e 'LUA_PATH=/work/.rocks/share/tarantool/?.lua;;' -e 'LUA_CPATH=/work/.rocks/lib/tarantool/?.so;;' \
    -v "$PWD/templates/ui:/work/templates/ui:ro" \
    -v "$PWD/templates/backend:/work/templates/backend:ro" \
    -v "$PWD/templates/config.lua:/work/templates/config.lua:ro" \
    -v "$PWD/resources:/work/resources:rw" -v "$data:/data:rw" -w /work \
    "$image" -u TT_INSTANCE_NAME -u TT_CONFIG tarantool init.lua
