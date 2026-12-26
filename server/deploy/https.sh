#!/usr/bin/env bash
# 只配置公开授权站点，管理入口继续使用私有连接。
set -euo pipefail
site=/etc/nginx/conf.d/traaauth-public.conf
webroot=/var/www/traaauth-acme
template=$(dirname -- "$0")/nginx.conf
fail() { echo "$1" >&2; exit 1; }
usage() { echo '用法：sudo traaauth https api.example.com [--preview]'; }

preview=false
domain=''
for arg in "$@"; do
    case $arg in
        -h|--help) usage; exit ;;
        --preview) preview=true ;;
        *) [[ -z $domain ]] || { usage >&2; exit 2; }
           domain=${arg,,} ;;
    esac
done
[[ ${#domain} -le 253 && $domain =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] ||
    fail '请填写授权域名，如 api.example.com，不含协议、端口和路径。'
directory=/etc/letsencrypt/live/traaauth-$domain
public_port=${TRAAUTH_PUBLIC_PORT:-8081}
if [[ ! $public_port =~ ^[1-9][0-9]{0,4}$ ]] || (( public_port > 65535 )); then
    fail 'TRAAUTH_PUBLIC_PORT 须为 1 到 65535 的整数。'
fi
http=$(cat <<EOF
server {
    listen 80;
    listen [::]:80;
    server_name $domain;
    location ^~ /.well-known/acme-challenge/ { root $webroot; }
    location / { return 404; }
}
EOF
)
public=$(sed -n '/^upstream traaauth_public {/,$p' "$template" |
    sed -e "s/api\.example\.test/$domain/g" \
        -e "s/127\.0\.0\.1:8081;/127.0.0.1:$public_port;/" \
        -e "s|/etc/nginx/traaauth/fullchain.pem|$directory/fullchain.pem|g" \
        -e "s|/etc/nginx/traaauth/private.key|$directory/privkey.pem|g" \
        -e '/listen 443 ssl;/a\    listen [::]:443 ssl;')
[[ $public == *'/api/realtime'* && $public != *'/api/manage'* && $public != *'/api/login'* ]] || fail '请检查授权站点模板。'
if $preview; then
    printf '%s\n%s\n' "$http" "$public"
    exit
fi

check_site() {
    local current
    current=$(nginx -T | sed 's/#.*//') || fail '请先修复现有 Nginx 配置。'
    if awk -v domain="$domain" 'BEGIN {RS=";"}
        {for (i=1; i<=NF; ++i) if ($i=="server_name")
            for (j=i+1; j<=NF; ++j) if (tolower($j)==domain) found=1}
        END {exit !found}' <<< "$current"; then
        fail '此域名已有站点，请按 --preview 的输出手动合并。'
    fi
    [[ ! $current =~ upstream[[:space:]]+traaauth_public[[:space:]]*\{ ]] ||
        fail '已有 traaauth_public 上游，请按 --preview 的输出核对原配置。'
}
reload_site() { nginx -t && systemctl reload nginx; }
rollback_site() {
    echo '已撤回本次站点配置，软件包和已签发的证书保留。请用 sudo certbot certificates 核对。' >&2
    rm -f -- "$site"
    reload_site
}

(( EUID == 0 )) || fail '请由服务器管理员使用 sudo 运行。'
systemctl is-active --quiet traaauth.service || fail '请先启动 TraaAuth。'
for path in "$site" "$directory"; do
    [[ ! -e $path && ! -L $path ]] || fail "$path 已存在，请按 --preview 的输出手动合并。"
done
packages=()
if command -v nginx >/dev/null; then
    check_site
else
    packages+=(nginx)
fi
command -v certbot >/dev/null || packages+=(certbot)
if (( ${#packages[@]} )); then
    command -v apt-get >/dev/null || fail "请先安装 ${packages[*]}，再配置 HTTPS。"
    echo "将通过 APT 安装 ${packages[*]}。"
fi
listeners=$(ss -Hltnp 'sport = :80 or sport = :443')
if [[ -n $listeners ]] && grep -qv '"nginx"' <<< "$listeners"; then
    fail '80 或 443 已由其他程序监听，请在原代理中合并 --preview 配置。'
fi
echo '域名的 A 和已设置的 AAAA 记录应指向本机，云安全组和防火墙应允许 TCP 80、443。'
read -r -p "为 $domain 配置 Nginx 并申请证书？[y/N] " reply
case ${reply,,} in y|yes) ;; *) echo '已取消。'; exit ;; esac
if (( ${#packages[@]} )); then
    apt-get update
    apt-get install -y --no-remove "${packages[@]}"
    check_site
fi
systemctl enable --now nginx
mkdir -p "$webroot"
(set -C; printf '%s\n' "$http" > "$site")
trap rollback_site EXIT
reload_site
certbot certonly --webroot -w "$webroot" -d "$domain" --cert-name "traaauth-$domain" \
    --deploy-hook 'systemctl reload nginx' --keep-until-expiring
printf '%s\n%s\n' "$http" "$public" > "$site"
reload_site
trap - EXIT
echo "已启用 https://$domain。请从外部验证终端登录、自动续验和退出重登。"
renewal='请核对本机的 Certbot 自动续期任务。'
for timer in certbot.timer certbot-renew.timer; do
    if systemctl cat "$timer" >/dev/null 2>&1; then
        systemctl enable --now "$timer"
        renewal="已启用证书续期任务 $timer。"
        break
    fi
done
echo "$renewal"
echo '管理端继续使用原来的私有连接。'
