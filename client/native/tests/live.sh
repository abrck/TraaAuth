#!/usr/bin/env bash
# 在装有 Docker 的 Linux 或 WSL 中执行。仅发布到临时回环端口。
set -euo pipefail
cd "$(dirname "$0")/../../.."
image=${TRAAUTH_TEST_IMAGE:-traaauth:source}
TRAAUTH_TOKEN=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
export TRAAUTH_TOKEN
if [[ $# == 1 && $1 == deployment ]]; then
    # 只准备源码和镜像，跳过系统账户和服务安装。
    source "${TRAAUTH_TEST_INSTALLER:-server/install.sh}"
    stage=$(mktemp -d "$PWD/.traaauth-test-XXXXXXXX")
    trap 'rm -rf -- "$stage"' EXIT
    prepare_server
    export TRAAUTH_TEST_SERVER="$stage/source/server"
    TRAAUTH_TEST_IMAGE=$(<"$TRAAUTH_TEST_SERVER/image.id")
    export TRAAUTH_TEST_IMAGE
    python3 -B server/tests/deployment.py
    exit
fi
mounts=(
    --rm --entrypoint sh -w /work -e TRAAUTH_TOKEN
    -e 'LUA_PATH=/work/.rocks/share/tarantool/?.lua;;' -e 'LUA_CPATH=/work/.rocks/lib/tarantool/?.so;;'
    -v "$PWD/server/core:/work/core:ro" -v "$PWD/server/init.lua:/work/init.lua:ro"
    -v "$PWD/server/apps.lua:/work/apps.lua:ro" -v "$PWD/server/templates:/seed/templates:ro"
    -v "$PWD/server/sdk:/work/sdk:ro" -v "$PWD/server/native:/seed/native:ro"
)
# 服务端测试在独立容器内通过回环访问自己，不发布任何端口。
if (( $# )); then
    for suite in "$@"; do
        extra=()
        modes=("")
        case "$suite" in
            data|activity|diagnostics|hpke|sdk-call) ;;
            # restart 与 rebuild 两种启动效果各跑一遍，两个分支都由同一套件验证。
            maintenance)
                extra+=(-e TRAAUTH_PROJECT=project)
                modes=("" "rebuild")
                ;;
            manage|management|projects|online|duplex|encrypted|sdk-timing) extra+=(-e WITH_SERVER=1) ;;
            sdk-c)
                dir=${TRAAUTH_TEST_C_DIR:?请指定 Linux C11 测试程序目录}
                [[ -x "$dir/first-login" && -x "$dir/sdk-parallel" ]] || {
                    echo '缺少可执行的 first-login 或 sdk-parallel' >&2
                    exit 2
                }
                extra+=(-v "$dir:/client:ro")
                ;;
            *) echo "未知测试 $suite" >&2; exit 2 ;;
        esac
        for mode in "${modes[@]}"; do
            echo "运行 tests/$suite.lua${mode:+（TRAAUTH_REBUILD=1）}"
            docker run "${mounts[@]}" --network none -v "$PWD/server/tests:/work/tests:ro" \
                "${extra[@]}" ${mode:+-e TRAAUTH_REBUILD=1} "$image" -ec '
                    test ! -e data && test ! -e resources
                    mkdir -pm 700 /run/traaauth
                    cp -R /seed/templates /seed/native .
                    unset TT_INSTANCE_NAME TT_CONFIG
                    if [ "$WITH_SERVER" = 1 ]; then
                        export SUITE="$1"
                        exec tarantool -e "dofile(\"init.lua\"); dofile(os.getenv(\"SUITE\")); os.exit(0)"
                    fi
                    if [ "$1" = tests/sdk-c.lua ]; then set -- "$1" /client/first-login /client/sdk-parallel; fi
                    exec tarantool "$@"
                ' -- "tests/$suite.lua"
        done
    done
    exit 0
fi
container=$(docker run "${mounts[@]}" -d \
  -p 127.0.0.1::8080 -e TRAAUTH_HOST=0.0.0.0 -e TRAAUTH_MAINTENANCE=1 \
  "$image" -ec '
    test ! -e data && test ! -e resources
    mkdir -pm 700 /run/traaauth
    cp -R /seed/templates /seed/native .
    exec env -u TT_INSTANCE_NAME -u TT_CONFIG tarantool init.lua
  ')
trap 'docker stop -t 3 "$container" >/dev/null 2>&1 || true' EXIT
TRAAUTH_TEST_PORT="$(docker port "$container" 8080/tcp | head -1 | cut -d: -f2)"
export TRAAUTH_TEST_PORT
for ((i=0;i<100;i++));do
  if curl -fsS --max-time 1 "http://127.0.0.1:$TRAAUTH_TEST_PORT/health" -o /dev/null 2>/dev/null;then break;fi
  if [[ $(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null) != true ]];then echo "测试服务启动失败" >&2;exit 1;fi
  sleep .1
done
curl -fsS --max-time 2 "http://127.0.0.1:$TRAAUTH_TEST_PORT/health" -o /dev/null
[[ $(curl -sS --max-time 2 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$TRAAUTH_TEST_PORT/") == 404 ]]
export TRAAUTH_TEST_TOKEN="$TRAAUTH_TOKEN"
unset TRAAUTH_TOKEN
cd client/native
if command -v cargo.exe >/dev/null && [[ $PWD == /mnt/* ]]; then
    export WSLENV="${WSLENV:+$WSLENV:}TRAAUTH_TEST_TOKEN:TRAAUTH_TEST_PORT:TRAAUTH_TEST_HIDDEN:RUSTUP_HOME:RUSTUP_TOOLCHAIN"
    cargo.exe test --release --locked live::desktop -- --ignored --exact --nocapture
else
    cargo test --release --locked live::desktop -- --ignored --exact --nocapture
fi
