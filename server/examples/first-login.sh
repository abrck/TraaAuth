#!/bin/sh
set -eu

inputs() {
    if [ ! -t 0 ]; then
        # 单次登录只读取三行，发送方保留管道时也能结束。
        head -n 3
        return
    fi
    printf '软件 ID：' >&2
    IFS= read -r id
    printf '签名公钥：' >&2
    IFS= read -r pin
    printf '%s\n%s\n' "$id" "$pin"
    saved=$(stty -g)
    trap 'stty "$saved"; printf "\n" >&2' EXIT
    trap 'exit 1' HUP INT TERM
    stty -echo
    printf '卡密：' >&2
    head -n 1
}

run() {
    docker exec -i -e TRAAUTH_URL -e TRAAUTH_DEVICE "${TRAAUTH_CONTAINER:-traaauth}" \
        env -u TT_INSTANCE_NAME -u TT_CONFIG tarantool examples/first-login.lua "$@"
}

if [ "$#" -eq 0 ]; then
    inputs | run
elif [ "$#" -eq 1 ] && [ "$1" = --points ]; then
    # 直接让容器读终端，查询失败或退出后不会有管道在等下一行。
    if [ -t 0 ]; then
        saved=$(stty -g)
        trap 'stty "$saved"' EXIT
        trap 'exit 1' HUP INT TERM
        stty -echo echonl
        printf '请依次输入软件 ID、签名公钥和卡密，每行一项，输入不回显。\n' >&2
    fi
    run --points
else
    printf '用法：sh server/examples/first-login.sh [--points]\n' >&2
    exit 2
fi
