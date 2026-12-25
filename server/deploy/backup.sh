#!/bin/sh
# 在停服期间备份部署目录和软件项目。管理令牌保存在目录外的 service.env。
set -eu
umask 077
server=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd -P)
case "${1:-}" in
    create)
        [ "$#" = 2 ] || { echo '请提供新的备份文件名。' >&2; exit 2; }
        dest=$(realpath -m -- "$2")
        case "$dest" in "$server"/*) echo '请将备份放在服务目录外。' >&2; exit 2 ;; esac
        if [ -n "${TRAAUTH_DATA:-}" ]; then
            echo '使用外部数据目录时，请按手册同时备份外部目录。' >&2
            exit 1
        fi
        running=$(docker container ls --format '{{.Names}}')
        if printf '%s\n' "$running" | grep -Fxq -- "${TRAAUTH_CONTAINER:-traaauth}"; then
            echo '请先停止服务，再创建一致的备份。' >&2
            exit 1
        fi
        [ -d "$server/data" ] && [ -d "$server/resources" ] && [ -s "$server/image.id" ] && [ -s "$server/image.tar" ] || {
            echo '请在已初始化且保存本地镜像的服务目录使用本工具。' >&2
            exit 1
        }
        tmp=$(mktemp -- "$dest.XXXXXXXX")
        trap 'rm -f -- "$tmp"' EXIT
        tar -C "$server/.." -czf "$tmp" server
        tar -tzf "$tmp" >/dev/null
        ln -T -- "$tmp" "$dest"
        echo "已创建备份 $dest。文件含签名私钥和卡密，请妥善保存。"
        ;;
    restore)
        [ "$#" = 3 ] || { echo '请提供可信的备份和新的恢复目录。' >&2; exit 2; }
        if [ ! -f "$2" ]; then echo '找不到备份文件，请核对路径。' >&2; exit 2; fi
        if [ -e "$3" ] || [ -L "$3" ]; then
            echo '恢复目录已存在，请选择不存在的新目录。' >&2
            exit 2
        fi
        case "$(realpath -m -- "$3")" in
            "$server"/*) echo '请在当前服务目录外恢复。' >&2; exit 2 ;;
        esac
        tar -tzf "$2" server/image.id server/image.tar server/resources server/data >/dev/null
        mkdir -m 700 -- "$3"
        tar -C "$3" -xzf "$2" --keep-old-files
        echo "已解包到 $3/server，未启动副本或切换服务。"
        echo '请检查数据和项目归属，按服务端手册在隔离环境核对软件 ID、签名公钥和卡密。'
        ;;
    *) echo '用法：backup.sh create FILE | backup.sh restore FILE NEW_DIR' >&2; exit 2 ;;
esac
