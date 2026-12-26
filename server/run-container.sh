#!/bin/sh
set -eu
cd "$(dirname "$0")"
if [ "${1:-}" = --built ]; then
    image=${TRAAUTH_IMAGE:?}
    shift
    if [ "${TRAAUTH_MAINTENANCE:-}" = 1 ]; then set -- "$@" -e TRAAUTH_REBUILD=1; fi
else
    [ -d .rocks ] || { echo '请先运行 tt rocks install http==1.9.1' >&2; exit 1; }
    image=tarantool/tarantool:3.9.0
    set -- -v "$PWD/src/core:/work/core:ro" -v "$PWD/src/init.lua:/work/init.lua:ro" \
        -v "$PWD/src/apps.lua:/work/apps.lua:ro" -v "$PWD/.rocks:/work/.rocks:ro" -v "${PWD%/*}/sdk:/work/sdk:ro"
fi
# 管理套接字只允许本机的代理进程访问，目录归服务账户所有。
socket_dir=${TRAAUTH_SOCKET_DIR:-/run/traaauth}
if [ -z "${TRAAUTH_SOCKET_VOLUME:-}" ]; then
    [ -d "$socket_dir" ] || (umask 077; mkdir -p "$socket_dir")
    [ "$(stat -c %a "$socket_dir")" = 700 ] || { echo '请将套接字目录权限设为 700' >&2; exit 1; }
fi
set -- "$@" -p "127.0.0.1:${TRAAUTH_PUBLIC_PORT:-8081}:8081" -e TRAAUTH_PUBLIC_HOST=0.0.0.0
# 首次维护时分离管理员模板。重建镜像和关闭维护均沿用这一份。
for directory in templates templates/ui templates/backend templates/config workbench; do
    if [ -L "$directory" ] || [ ! -d "$directory" ]; then
        echo "请检查工作台和模板目录 $directory" >&2
        exit 1
    fi
done
if [ -L overrides ] || [ -L overrides/ui ]; then echo '定制模板目录不能是符号链接' >&2; exit 1; fi
if [ "${TRAAUTH_MAINTENANCE:-}" = 1 ] && [ ! -d overrides/ui ]; then
    mkdir -p overrides
    stage=$(mktemp -d overrides/.ui.XXXXXX)
    cp -R templates/ui "$stage/template"
    if [ "$(id -u)" = 0 ] && [ -n "${TRAAUTH_USER:-}" ]; then
        chown -R -- "$TRAAUTH_USER" "$stage/template"
    fi
    mv "$stage/template" overrides/ui
    rmdir "$stage"
fi
ui=templates/ui
if [ -d overrides/ui ]; then ui=overrides/ui; fi
[ -f "$ui/App.json" ] || { echo "缺少 $ui/App.json" >&2; exit 1; }
health='curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:8081/health && curl -fsS --max-time 3 -o /dev/null --unix-socket /run/traaauth/manager.sock http://localhost/health'
if [ -n "${TRAAUTH_TOKEN:-}" ]; then
    health="$health && curl -fsS --max-time 3 -o /dev/null http://127.0.0.1:8080/health"
    set -- "$@" -e TRAAUTH_TOKEN -p "127.0.0.1:${TRAAUTH_PORT:-8080}:8080"
fi
if [ "${TRAAUTH_MAINTENANCE:-}" = 1 ]; then
    # 只挂载允许维护的原生工程和服务源码，不挂载仓库根目录。
    for directory in src ../client; do
        if [ -L "$directory" ] || [ ! -d "$directory" ]; then
            echo "请检查维护源码目录 $directory" >&2
            exit 1
        fi
    done
    host=$(cd ../client && pwd -P)
    set -- "$@" -v "$PWD/src:/project/server/src:rw" -v "$host:/project/client:rw" \
        -e TRAAUTH_PROJECT=/project -e TRAAUTH_MAINTENANCE=1
    template_mode=rw
else
    template_mode=ro
fi
data=${TRAAUTH_DATA:-$PWD/data}
mkdir -p "$data" "$PWD/resources"
data=$(cd "$data" && pwd -P)
exec docker run --rm --name "${TRAAUTH_CONTAINER:-traaauth}" --entrypoint env \
    --ulimit "nofile=${TRAAUTH_NOFILE:-65536}" \
    --user "${TRAAUTH_USER:-$(id -u):$(id -g)}" "$@" \
    --health-cmd="$health" \
    --health-interval=15s --health-start-period=5s --health-timeout=10s --health-retries=3 \
    -v "${TRAAUTH_SOCKET_VOLUME:-$socket_dir}:/run/traaauth" -e TRAAUTH_TRUSTED_PROXY -e TRAAUTH_HOST=0.0.0.0 -e TRAAUTH_DATA=/data \
    -e 'LUA_PATH=/work/.rocks/share/tarantool/?.lua;;' -e 'LUA_CPATH=/work/.rocks/lib/tarantool/?.so;;' \
    -v "$PWD/$ui:/work/templates/ui:$template_mode" \
    -v "$PWD/templates/backend:/work/templates/backend:$template_mode" \
    -v "$PWD/templates/config:/work/templates/config:$template_mode" \
    -v "$PWD/workbench:/work/workbench:rw" -v "$PWD/resources:/work/resources:rw" -v "$data:/data:rw" -w /work \
    "$image" -u TT_INSTANCE_NAME -u TT_CONFIG tarantool init.lua
