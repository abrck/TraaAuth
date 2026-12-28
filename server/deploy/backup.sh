#!/bin/sh
# 停服后备份同一版本的服务、软件项目和原生工程。根目录只收集构建输入。
set -eu
umask 077
server=$(CDPATH='' cd -- "$(dirname "$0")/.." && pwd -P)
case "${1:-}" in
    create)
        [ "$#" = 2 ] || { echo '请提供新的备份文件名。' >&2; exit 2; }
        dest=$(realpath -m -- "$2")
        case "$dest" in "$server"/*|"${server%/*}/client"/*|"${server%/*}/sdk"/*) echo '请将备份放在部署源码目录外。' >&2; exit 2 ;; esac
        if [ -n "${TRAAUTH_DATA:-}" ]; then
            echo '使用外部数据目录时，请按手册同时备份外部目录。' >&2
            exit 1
        fi
        running=$(docker container ls --format '{{.Names}}')
        if printf '%s\n' "$running" | grep -Fxq -- "${TRAAUTH_CONTAINER:-traaauth}"; then
            echo '请先停止服务，再创建一致的备份。' >&2
            exit 1
        fi
        for directory in "$server/data" "$server/resources"; do
            [ ! -L "$directory" ] && [ -d "$directory" ] || {
                echo '数据目录和资源目录必须是真实目录，不能是符号链接。' >&2
                exit 1
            }
        done
        [ -s "$server/image.id" ] && [ -s "$server/image.tar" ] || {
            echo '请在已初始化且保存本地镜像的服务目录使用本工具。' >&2
            exit 1
        }
        tmp=$(mktemp -- "$dest.XXXXXXXX")
        trap 'rm -f -- "$tmp"' EXIT
        tar -C "$server/.." -czf "$tmp" server sdk .dockerignore LICENSE rust-toolchain.toml \
            scripts/package_desktop.py scripts/TraaAuth.sh docs/NATIVE.md \
            client/src client/assets client/licenses client/examples client/app.rc client/build.rs client/Cargo.toml \
            client/Cargo.lock client/clippy.toml client/deny.toml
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
            "$server"/*|"${server%/*}/client"/*|"${server%/*}/sdk"/*) echo '请在当前部署源码目录外恢复。' >&2; exit 2 ;;
        esac
        listing=$(tar -tzf "$2") || { echo '备份归档无法读取。' >&2; exit 2; }
        for directory in server/data server/resources; do
            printf '%s\n' "$listing" | grep -Fxq "$directory/" || {
                echo "备份中的 $directory 不是目录，已拒绝恢复。" >&2
                exit 2
            }
            if printf '%s\n' "$listing" | grep -Fxq "$directory"; then
                echo "备份中的 $directory 是符号链接或非目录，已拒绝恢复。" >&2
                exit 2
            fi
        done
        tar -tzf "$2" server/image.id server/image.tar server/resources server/data \
            server/src/init.lua server/workbench/ui/App.json server/workbench/ui/Login.json \
            server/workbench/ui/Maintenance.json server/templates/backend/main.lua \
            server/workbench/commands/main.lua server/templates/ui/App.json server/templates/config/policy.lua \
            sdk/lua/traaauth.lua client/Cargo.toml client/Cargo.lock client/src/main.rs client/build.rs \
            client/examples/ai_recipes/Cargo.toml \
            scripts/package_desktop.py scripts/TraaAuth.sh docs/NATIVE.md LICENSE rust-toolchain.toml >/dev/null
        mkdir -m 700 -- "$3"
        trap 'rm -rf -- "$3"' EXIT
        tar -C "$3" -xzf "$2" --keep-old-files
        trap - EXIT
        echo "已解包到 $3，未启动副本或切换服务。"
        echo '请检查数据和项目归属，按服务端手册在隔离环境核对软件 ID、签名公钥和卡密。'
        ;;
    *) echo '用法：backup.sh create FILE | backup.sh restore FILE NEW_DIR' >&2; exit 2 ;;
esac
