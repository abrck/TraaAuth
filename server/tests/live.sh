#!/usr/bin/env bash
# 在装有 Docker 的 Linux 或 WSL 中执行。仅发布到临时回环端口。
set -euo pipefail
cd "$(dirname "$0")/../.."
image=${TRAAUTH_TEST_IMAGE:-traaauth:source}
TRAAUTH_ADMIN_USER=${TRAAUTH_ADMIN_USER:-admin}
TRAAUTH_ADMIN_PASS=${TRAAUTH_ADMIN_PASS:-TraaTestPass1234!}
export TRAAUTH_ADMIN_USER TRAAUTH_ADMIN_PASS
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
    --rm --entrypoint sh -w /work -e TRAAUTH_ADMIN_USER -e TRAAUTH_ADMIN_PASS
    -e 'LUA_PATH=/work/.rocks/share/tarantool/?.lua;;' -e 'LUA_CPATH=/work/.rocks/lib/tarantool/?.so;;'
    -v "$PWD/server/src/infra:/work/infra:ro" -v "$PWD/server/src/storage:/work/storage:ro"
    -v "$PWD/server/src/engine:/work/engine:ro" -v "$PWD/server/src/realtime:/work/realtime:ro"
    -v "$PWD/server/src/admin:/work/admin:ro" -v "$PWD/server/src/api:/work/api:ro"
    -v "$PWD/server/src/init.lua:/work/init.lua:ro"
    -v "$PWD/server/templates:/seed/templates:ro"
)
# 服务端测试在独立容器内通过回环访问自己，不发布任何端口。
if (( $# )); then
    for suite in "$@"; do
        extra=()
        case "$suite" in
            data|activity|diagnostics|hpke|sandbox|limits) ;;
            projects|workbench|manage|management|online|encrypted|shield)
                extra+=(-e WITH_SERVER=1)
                ;;
            # 用小额度验证登录握手令牌桶：来源与全局均不补充，便于精确计数。
            throttle)
                extra+=(-e WITH_SERVER=1 -e TRAAUTH_LOGIN_LIMIT=5/0
                    -e TRAAUTH_LOGIN_GLOBAL_LIMIT=20/0 -e TRAAUTH_TRUSTED_PROXY=127.0.0.1)
                ;;
            sdk-c)
                dir=${TRAAUTH_TEST_C_DIR:?请指定 Linux C11 测试程序目录}
                [[ -x "$dir/example-login" && -x "$dir/sdk-parallel" ]] || {
                    echo '缺少可执行的 example-login 或 sdk-parallel' >&2
                    exit 2
                }
                extra+=(-v "$dir:/client:ro")
                ;;
            *) echo "未知测试 $suite" >&2; exit 2 ;;
        esac
        echo "运行 tests/$suite.lua"
        docker run "${mounts[@]}" --network none -v "$PWD/server/tests:/work/tests:ro" \
            "${extra[@]}" "$image" -ec '
                test ! -e data && test ! -e resources
                cp -R /seed/templates .
                unset TT_INSTANCE_NAME TT_CONFIG
                if [ "$WITH_SERVER" = 1 ]; then
                    export SUITE="$1"
                    exec tarantool -e "dofile(\"init.lua\"); dofile(os.getenv(\"SUITE\")); os.exit(0)"
                fi
                if [ "$1" = tests/sdk-c.lua ]; then set -- "$1" /client/example-login /client/sdk-parallel; fi
                exec tarantool "$@"
            ' -- "tests/$suite.lua"
    done
    exit 0
fi
echo '请指定至少一个服务端测试套件，例如：bash server/tests/live.sh workbench projects manage' >&2
exit 2
