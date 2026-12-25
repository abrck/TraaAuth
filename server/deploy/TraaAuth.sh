#!/usr/bin/env bash
# 从管理电脑连接。SSH 负责主机验证和认证，脚本不接收密码。
set -euo pipefail
if [[ ${1:-} == --help || ${1:-} == -h ]]; then
    echo '连接已有服务器  bash TraaAuth.sh 用户名@服务器地址 [本机端口]'
    echo '本机端口默认 18080，按 Ctrl+C 断开转发。'
    exit 0
fi
if [[ ! -t 0 ]]; then
    echo '请在交互终端运行，以便完成 SSH 登录。' >&2
    exit 1
fi
if (( $# == 0 )); then
    read -r -p 'SSH 登录地址（用户名@服务器地址） ' host port
    port=${port:-18080}
else
    host=$1
    port=${2:-18080}
fi
if (( $# > 2 )) || [[ -z $host || $host == -* || $host =~ [[:space:]] ||
    ! $port =~ ^[1-9][0-9]{0,4}$ ]] || (( port > 65535 )); then
    echo '请填写用户名@服务器地址或 SSH 主机名。本机端口须为 1 到 65535 的数字。' >&2
    exit 2
fi
echo "管理地址 127.0.0.1:$port。按 Ctrl+C 断开转发。"
exec ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 \
    -L "127.0.0.1:$port:127.0.0.1:8080" -- "$host"
