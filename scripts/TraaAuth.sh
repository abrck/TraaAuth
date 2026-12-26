#!/usr/bin/env bash
# 从管理电脑连接。SSH 负责主机验证和认证，脚本不接收密码。
set -euo pipefail
if [[ ${1:-} == --help || ${1:-} == -h ]]; then
    echo '连接已有服务器  bash TraaAuth.sh 用户名@服务器地址 [本机端口]'
    echo '本机端口默认 18080。服务器管理端口默认 8080，可用 TRAAUTH_PORT 指定。'
    exit 0
fi
if (( $# == 0 )); then
    read -r -p 'SSH 登录地址（用户名@服务器地址） ' host port || {
        echo '请提供 SSH 登录地址。' >&2
        exit 2
    }
    port=${port:-18080}
else
    host=$1
    port=${2:-18080}
fi
if (( $# > 2 )) || [[ -z $host || $host == -* || $host =~ [[:space:]] ]]; then
    echo '请填写用户名@服务器地址或 SSH 主机名。' >&2
    exit 2
fi
remote_port=${TRAAUTH_PORT:-8080}
for value in "$port" "$remote_port"; do
    if [[ ! $value =~ ^[1-9][0-9]{0,4}$ ]] || (( value > 65535 )); then
        echo '本机端口和服务器管理端口须为 1 到 65535 的整数。' >&2
        exit 2
    fi
done
echo "管理地址 127.0.0.1:$port。按 Ctrl+C 断开转发。"
exec ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
    -L "127.0.0.1:$port:127.0.0.1:$remote_port" -- "$host"
