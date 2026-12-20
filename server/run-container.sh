#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ "${1:-}" = --built ]; then
    image=${TRAAUTH_IMAGE:?}
    shift
    if [ "${TRAAUTH_MAINTENANCE:-}" = 1 ]; then set -- "$@" -e TRAAUTH_REBUILD=1; fi
else
    [ -f .deps/http/lib.so ] || { echo '请先运行 sh install-http.sh' >&2; exit 1; }
    image=tarantool/tarantool:3.9.0
    set -- -v "$PWD:/work:ro"
fi
# 管理套接字只允许本机的代理进程访问，目录归服务账户所有。
socket_dir=${TRAAUTH_SOCKET_DIR:-/run/traaauth}
if [ -z "${TRAAUTH_SOCKET_VOLUME:-}" ]; then
    [ -d "$socket_dir" ] || (umask 077; mkdir -p "$socket_dir")
    [ "$(stat -c %a "$socket_dir")" = 700 ] || { echo '请将套接字目录权限设为 700' >&2; exit 1; }
fi
set -- "$@" -p "127.0.0.1:${TRAAUTH_PUBLIC_PORT:-8081}:8081" -e TRAAUTH_PUBLIC_HOST=0.0.0.0
# 启动页和内置工作台从 ui/src 构建。管理员修改的模板单独挂载，重建时继续沿用。
frontend=ui/src
# 源码部署的宿主机无需 Node。离线包已包含构建时生成的 ui/src/shared。
if [ ! -d ui/template ] && [ -d ../shared ]; then
    mkdir -p ui/src/shared
    cp -R ../shared/editor ../shared/workbench ../shared/theme.ts ui/src/shared/
fi
if [ -L ui/template ]; then echo 'ui/template 不能是符号链接' >&2; exit 1; fi
if [ "${TRAAUTH_MAINTENANCE:-}" = 1 ] && [ ! -d ui/template ]; then
    stage=$(mktemp -d ui/.template.XXXXXX)
    cp -R ui/src "$stage/template"
    mv "$stage/template" ui/template
    rmdir "$stage"
fi
if [ -d ui/template ]; then frontend=ui/template; fi
if [ -n "${TRAAUTH_TOKEN:-}" ]; then
    set -- "$@" -e TRAAUTH_TOKEN -p "127.0.0.1:${TRAAUTH_PORT:-8080}:8080"
fi
if [ "${TRAAUTH_MAINTENANCE:-}" = 1 ]; then
    set -- "$@" -v "$PWD:/project:rw" -e TRAAUTH_PROJECT=/project -e TRAAUTH_MAINTENANCE=1
fi
data=${TRAAUTH_DATA:-$PWD/data}
mkdir -p "$data" "$PWD/resources"
data=$(cd "$data" && pwd -P)
exec docker run --rm --name "${TRAAUTH_CONTAINER:-traaauth}" --entrypoint env \
    --ulimit "nofile=${TRAAUTH_NOFILE:-65536}" \
    --user "${TRAAUTH_USER:-$(id -u):$(id -g)}" "$@" \
    --health-cmd='curl -fsS --max-time 3 -o /dev/null -X POST http://127.0.0.1:8081/api/key && curl -fsS --max-time 3 -o /dev/null --unix-socket /run/traaauth/manager.sock http://localhost/ui-version' \
    --health-interval=15s --health-start-period=5s --health-timeout=7s --health-retries=3 \
    -v "${TRAAUTH_SOCKET_VOLUME:-$socket_dir}:/run/traaauth" -e TRAAUTH_TRUSTED_PROXY -e TRAAUTH_HOST=0.0.0.0 -e TRAAUTH_DATA=/data \
    -e 'LUA_PATH=/work/.deps/?.lua;;' -e 'LUA_CPATH=/work/.deps/?.so;;' \
    -v "$PWD/$frontend:/work/ui/src:rw" -v "$PWD/templates:/work/templates:rw" \
    -v "$PWD/resources:/work/resources:rw" -v "$data:/data:rw" -w /work \
    "$image" -u TT_INSTANCE_NAME -u TT_CONFIG tarantool init.lua
