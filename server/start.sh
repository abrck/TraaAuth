#!/bin/sh
set -eu
cd "$(dirname "$0")"
name=${TRAAUTH_CONTAINER:-traaauth}
export TRAAUTH_IMAGE="${TRAAUTH_IMAGE:-traaauth:source}"
wait_ready() {
    # 轮询窗口需覆盖健康检查的时间线：首次检查约在启动后 15 秒，三次失败约 45 秒判 unhealthy，留出余量。
    for _ in $(seq 1 90); do
        status=$(docker inspect --format '{{.State.Health.Status}}' "$container" 2>/dev/null) || {
            # systemd 的启动后检查可能先于容器创建。
            if [ "$container" = "$name" ] && { [ -z "${MAINPID:-}" ] || kill -0 "$MAINPID" 2>/dev/null; }; then
                sleep 1
                continue
            fi
            echo '容器已退出或无法查询，请用相同环境运行 sh server/start.sh --foreground 查看启动错误。' >&2
            exit 1
        }
        case $status in
            healthy)
                if [ -n "${TRAAUTH_TOKEN:-}" ]; then
                    echo "TraaAuth 已就绪。授权地址 http://127.0.0.1:${TRAAUTH_PUBLIC_PORT:-8081}，管理接口已启用，桌面端可填写管理令牌连接（远程使用 SSH 转发或 HTTPS 代理）。"
                else
                    echo "TraaAuth 已就绪。授权地址 http://127.0.0.1:${TRAAUTH_PUBLIC_PORT:-8081}。未设置 TRAAUTH_TOKEN，桌面端无法连接管理接口。"
                fi
                exit 0 ;;
            unhealthy) break ;;
        esac
        sleep 1
    done
    echo "服务未就绪。请检查数据、项目和套接字目录权限，运行 docker logs $name 查看日志。" >&2
    exit 1
}

if [ "${1:-}" = --wait ]; then
    container=$name
    wait_ready
fi
if docker container inspect "$name" >/dev/null 2>&1; then
    echo "容器 $name 已存在，请先用 docker inspect $name 核对，未替换已有容器。" >&2
    exit 1
fi
[ -f src/init.lua ] && [ -f workbench/ui/App.json ] && [ -f workbench/ui/Login.json ] &&
    [ -f workbench/ui/Maintenance.json ] && [ -f workbench/commands/main.lua ] &&
    [ -f templates/ui/App.json ] && [ -f templates/backend/main.lua ] && [ -f templates/config/policy.lua ] || {
    echo '缺少服务入口、工作台或模板，请检查 server/src、server/workbench 和 server/templates。' >&2
    exit 1
}

if [ -z "${TRAAUTH_SOCKET_VOLUME:-}" ]; then
    socket_dir=${TRAAUTH_SOCKET_DIR:-/run/traaauth}
    user=${TRAAUTH_USER:-$(id -u):$(id -g)}
    if [ ! -d "$socket_dir" ] && ! mkdir -m 700 "$socket_dir" 2>/dev/null; then
        echo "需要管理员权限为服务账户创建 $socket_dir"
        sudo install -d -m 700 -o "${user%:*}" -g "${user#*:}" "$socket_dir"
    fi
    [ "$(stat -c '%u:%a' "$socket_dir")" = "${user%:*}:700" ] || {
        echo "请确认 $socket_dir 属于 UID ${user%:*}，权限为 700。" >&2
        exit 1
    }
fi

if [ "${1:-}" = --offline ]; then
    shift
    [ -s image.tar ] && [ -s image.id ] || {
        echo '缺少离线镜像，请恢复同版备份，或去掉 --offline 从源码构建。' >&2
        exit 1
    }
    TRAAUTH_IMAGE=$(cat image.id)
    if [ "$(docker image inspect -f '{{.Id}}' "$TRAAUTH_IMAGE" 2>/dev/null)" != "$TRAAUTH_IMAGE" ]; then
        docker load -i image.tar
        [ "$(docker image inspect -f '{{.Id}}' "$TRAAUTH_IMAGE")" = "$TRAAUTH_IMAGE" ] || {
            echo '离线镜像与 image.id 不一致，请核对同版备份。' >&2
            exit 1
        }
    fi
else
    docker build -f Dockerfile -t "$TRAAUTH_IMAGE" ..
fi
if [ "${1:-}" = --foreground ]; then
    exec sh run-container.sh --built
fi
container=$(sh run-container.sh --built -d)
wait_ready
