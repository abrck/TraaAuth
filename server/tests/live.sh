#!/usr/bin/env bash
# 在装有 Docker 的 Linux 或 WSL 中执行。仅发布到临时回环端口。
set -euo pipefail
cd "$(dirname "$0")/../.."
image=${TRAAUTH_TEST_IMAGE:-traaauth:source}
TRAAUTH_TOKEN=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
export TRAAUTH_TOKEN
if [[ $# == 1 && $1 == deployment ]]; then
    # 只准备源码和镜像，跳过系统账户和服务安装。
    # shellcheck source=server/install.sh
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
    -v "$PWD/server/src/core:/work/core:ro" -v "$PWD/server/src/init.lua:/work/init.lua:ro"
    -v "$PWD/server/src/apps.lua:/work/apps.lua:ro" -v "$PWD/server/templates:/seed/templates:ro"
    -v "$PWD/server/workbench:/seed/workbench:ro"
    -v "$PWD/sdk:/work/sdk:ro"
)
# 服务端测试在独立容器内通过回环访问自己，不发布任何端口。
if (( $# )); then
    for suite in "$@"; do
        extra=()
        modes=("")
        case "$suite" in
            data|activity|diagnostics|hpke|sdk-call|sandbox|limits) ;;
            # restart 与 rebuild 两种启动效果各跑一遍，两个分支都由同一套件验证。
            maintenance)
                extra+=(-e TRAAUTH_PROJECT=project)
                modes=("" "rebuild")
                ;;
            # 本套件会改写临时界面模板，走和线上相同的维护开关。
            projects) extra+=(-e WITH_SERVER=1 -e TRAAUTH_MAINTENANCE=1) ;;
            workbench|manage|management|online|duplex|encrypted|sdk-timing) extra+=(-e WITH_SERVER=1) ;;
            # 用小额度验证登录握手令牌桶：来源与全局均不补充，便于精确计数。
            throttle)
                extra+=(-e WITH_SERVER=1 -e TRAAUTH_LOGIN_LIMIT=5/0
                    -e TRAAUTH_LOGIN_GLOBAL_LIMIT=20/0 -e TRAAUTH_TRUSTED_PROXY=127.0.0.1)
                ;;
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
                    cp -R /seed/templates /seed/workbench .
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
echo '请指定至少一个服务端测试套件，例如：bash server/tests/live.sh workbench projects maintenance' >&2
exit 2
