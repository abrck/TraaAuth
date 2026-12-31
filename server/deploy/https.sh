#!/usr/bin/env bash
# 配置 TraaAuth Nginx HTTPS 反向代理：支持管理域名、管理公网 IPv4（自定义端口）与终端授权域名。
set -euo pipefail
site=/etc/nginx/conf.d/traaauth-public.conf
webroot=/var/www/traaauth-acme
template=$(dirname -- "$0")/nginx.conf
fail() { echo "$1" >&2; exit 1; }
usage() {
    cat <<'HELP'
用法：
  sudo traaauth https 授权域名 [--preview]
  sudo traaauth https --manage-domain 管理域名 [--manage-port 端口] [--preview]
  sudo traaauth https --manage-ip 公网IPv4 [--manage-port 端口] [--preview]
HELP
}

manage_mode=''
prepare=false
preview=false
domain=''
custom_tls_port=${TRAAUTH_TLS_PORT:-}
while (( $# > 0 )); do
    case $1 in
        -h|--help) usage; exit ;;
        --manage-ip) manage_mode=ip ;;
        --manage-domain) manage_mode=domain ;;
        --manage-port)
            shift
            (( $# > 0 )) || { usage >&2; exit 2; }
            custom_tls_port=$1 ;;
        --prepare) prepare=true ;;
        --preview) preview=true ;;
        *)
            [[ -z $domain ]] || { usage >&2; exit 2; }
            domain=${1,,} ;;
    esac
    shift
done

management=false
[[ -n $manage_mode ]] && management=true
if $prepare && ! $management; then usage >&2; exit 2; fi

if [[ $manage_mode == ip ]]; then
    octet='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
    [[ $domain =~ ^($octet\.){3}$octet$ ]] || fail '请提供公网 IPv4，不含协议、端口和路径。'
    site=/etc/nginx/conf.d/traaauth-manage.conf
    upstream=traaauth_manage
    tls_port=${custom_tls_port:-18080}
    backend=${TRAAUTH_PORT:-8080}
    cert_args=(--preferred-profile shortlived --ip-address "$domain")
elif [[ $manage_mode == domain ]]; then
    [[ ${#domain} -le 253 && $domain =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] ||
        fail '请填写管理域名，如 panel.example.com，不含协议、端口和路径。'
    site=/etc/nginx/conf.d/traaauth-manage.conf
    upstream=traaauth_manage
    tls_port=${custom_tls_port:-443}
    backend=${TRAAUTH_PORT:-8080}
    cert_args=(-d "$domain")
else
    [[ ${#domain} -le 253 && $domain =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] ||
        fail '请填写授权域名，如 api.example.com，不含协议、端口和路径。'
    upstream=traaauth_public
    tls_port=443
    backend=${TRAAUTH_PUBLIC_PORT:-8081}
    cert_args=(-d "$domain")
fi

directory=/etc/letsencrypt/live/traaauth-$domain
for p in "$backend" "$tls_port"; do
    if [[ ! $p =~ ^[1-9][0-9]{0,4}$ ]] || (( p > 65535 )); then
        fail '端口须为 1 到 65535 的整数。'
    fi
done
if $management && (( tls_port == 80 )); then
    fail 'HTTPS 管理端口不能与 ACME 验证端口 80 相同。'
fi

ipv6_listen='    listen [::]:80;'
if [ ! -s /proc/net/if_inet6 ]; then ipv6_listen=''; fi
http=$(cat <<EOF
server {
    listen 80;
$ipv6_listen
    server_name $domain;
    location ^~ /.well-known/acme-challenge/ { root $webroot; }
    location / { return 404; }
}
EOF
)
if $management; then
    block=$(sed '/^upstream traaauth_public {/,$d' "$template")
    [[ $block == *'location = /api/login {'* && $block == *'location ^~ /api/ {'* && $block != *'/api/realtime'* ]] ||
        fail '请检查管理站点模板。'
    if [[ $manage_mode == ip ]]; then
        listen_line="listen $tls_port ssl default_server;"
    else
        listen_line="listen $tls_port ssl;"
    fi
    block=$(sed -e "s/manage\.example\.test/$domain/g" \
        -e "s/127\.0\.0\.1:8080;/127.0.0.1:$backend;/" \
        -e "s/listen 443 ssl;/$listen_line/" <<< "$block")
    if [[ $manage_mode == domain ]] && [ -s /proc/net/if_inet6 ]; then
        block=$(sed -e "/listen $tls_port ssl;/a\\    listen [::]:$tls_port ssl;" <<< "$block")
    fi
else
    block=$(sed -n '/^upstream traaauth_public {/,$p' "$template" |
        sed -e "s/api\.example\.test/$domain/g" \
            -e "s/127\.0\.0\.1:8081;/127.0.0.1:$backend;/")
    if [ -s /proc/net/if_inet6 ]; then
        block=$(sed -e '/listen 443 ssl;/a\    listen [::]:443 ssl;' <<< "$block")
    fi
    [[ $block == *'/api/realtime'* && $block != *'location ^~ /api/ {'* && $block != *'/api/login'* ]] || fail '请检查授权站点模板。'
fi
block=$(sed -e "s|/etc/nginx/traaauth/fullchain.pem|$directory/fullchain.pem|g" \
    -e "s|/etc/nginx/traaauth/private.key|$directory/privkey.pem|g" <<< "$block")
if $preview; then
    printf '%s\n%s\n' "$http" "$block"
    exit
fi

check_site() {
    local current
    current=$(nginx -T | sed 's/#.*//') || fail '请先修复现有 Nginx 配置。'
    if awk -v domain="$domain" 'BEGIN {RS=";"}
        {for (i=1; i<=NF; ++i) if ($i=="server_name")
            for (j=i+1; j<=NF; ++j) if (tolower($j)==domain) found=1}
        END {exit !found}' <<< "$current"; then
        fail '此地址已有站点，请按 --preview 的输出手动合并。'
    fi
    [[ ! $current =~ upstream[[:space:]]+${upstream}[[:space:]]*\{ ]] ||
        fail "已有 $upstream 上游，请按 --preview 的输出核对原配置。"
}
reload_site() { nginx -t && systemctl reload nginx; }
rollback_site() {
    echo '已撤回本次站点配置，软件包和已签发的证书保留。请用 sudo certbot certificates 核对。' >&2
    rm -f -- "$site"
    reload_site
}

(( EUID == 0 )) || fail '请由服务器管理员使用 sudo 运行。'
if ! $prepare; then
    systemctl is-active --quiet traaauth.service || fail '请先启动 TraaAuth。'
fi
for path in "$site" "$directory"; do
    if $management && [[ $path == "$directory" && -f $directory/fullchain.pem && -f $directory/privkey.pem && -f /etc/letsencrypt/renewal/traaauth-$domain.conf ]]; then
        continue
    fi
    [[ ! -e $path && ! -L $path ]] || fail "$path 已存在，请按 --preview 的输出手动合并。"
done
renewal_timer=''
if [[ $manage_mode == ip ]]; then
    command -v certbot >/dev/null ||
        fail '公网 IP 证书需要预先安装 Certbot 5.4 或更高版本（https://certbot.eff.org/），或改用 --manage-domain 域名证书。'
    version=$(certbot --version 2>&1)
    if [[ ! $version =~ certbot[[:space:]]+([0-9]+)\.([0-9]+) ]] ||
        (( BASH_REMATCH[1] < 5 || (BASH_REMATCH[1] == 5 && BASH_REMATCH[2] < 4) )); then
        fail 'IP 证书需要 Certbot 5.4 或更高版本，请升级后重试或改用 --manage-domain。'
    fi
    for timer in certbot.timer certbot-renew.timer snap.certbot.renew.timer; do
        if systemctl cat "$timer" >/dev/null 2>&1; then
            renewal_timer=$timer
            break
        fi
    done
    [[ -n $renewal_timer ]] || fail 'IP 证书有效期短，请先配置 Certbot 自动续期定时器。'
fi
packages=()
if command -v nginx >/dev/null; then
    check_site
else
    packages+=(nginx)
fi
command -v certbot >/dev/null || packages+=(certbot)
if $management && ! command -v curl >/dev/null; then packages+=(curl); fi
if (( ${#packages[@]} )); then
    command -v apt-get >/dev/null || fail "请先安装 ${packages[*]}，再配置 HTTPS。"
    echo "将通过 APT 安装 ${packages[*]}。"
fi
listeners=$(ss -Hltnp "sport = :80 or sport = :$tls_port")
if [[ -n $listeners ]] && grep -qv '"nginx"' <<< "$listeners"; then
    fail "80 或 $tls_port 已由其他程序监听，请核对端口归属。"
fi
if $management; then
    if [[ $manage_mode == ip ]]; then
        busy=$(ss -Hltn "sport = :$tls_port")
        [[ -z $busy ]] || fail "$tls_port 已被占用。请指定空闲端口或核对原服务。"
    fi
    if ! $prepare; then
        [[ $(docker port "${TRAAUTH_CONTAINER:-traaauth}" 8080/tcp) == "127.0.0.1:$backend" ]] || fail '请核对管理端口的本机映射。'
        echo "将配置 https://$domain${tls_port:+$([[ $tls_port == 443 ]] || echo ":$tls_port")} 管理入口。"
    fi
else
    echo '域名的 A 和已设置的 AAAA 记录应指向本机，云安全组和防火墙应允许 TCP 80、443。'
    read -r -p "为 $domain 配置 Nginx 并申请证书？[y/N] " reply
    case ${reply,,} in y|yes) ;; *) echo '已取消。'; exit ;; esac
fi
if (( ${#packages[@]} )); then
    apt-get update
    apt-get install -y --no-remove "${packages[@]}"
    check_site
fi
if $management; then
    if $prepare; then exit 0; fi
    if [[ -n $renewal_timer ]]; then
        systemctl enable --now "$renewal_timer"
    fi
fi
systemctl enable --now nginx
mkdir -p "$webroot"
(set -C; printf '%s\n' "$http" > "$site")
trap rollback_site EXIT
reload_site
certbot certonly --webroot -w "$webroot" "${cert_args[@]}" --cert-name "traaauth-$domain" \
    --deploy-hook 'systemctl reload nginx' --keep-until-expiring
printf '%s\n%s\n' "$http" "$block" > "$site"
reload_site
if $management; then
    code=$(curl --noproxy '*' --connect-to "$domain:$tls_port:127.0.0.1:$tls_port" \
        --retry 3 --retry-connrefused --max-time 5 -sS -o /dev/null -w '%{http_code}' \
        "https://$domain:$tls_port/api/login") || fail '本机 HTTPS 登录检查失败，请核对证书和代理。'
    [[ $code == 200 ]] || fail "登录接口返回 HTTP $code，请检查管理站点。"
fi
trap - EXIT
url_suffix=$([[ $tls_port == 443 ]] && echo '' || echo ":$tls_port")
if $management; then
    echo "管理地址 https://$domain$url_suffix"
    echo '本机 HTTPS 登录检查通过。'
    for timer in certbot.timer certbot-renew.timer snap.certbot.renew.timer; do
        if systemctl cat "$timer" >/dev/null 2>&1; then
            systemctl enable --now "$timer"
            echo "已启用证书续期任务 $timer。"
            break
        fi
    done
    exit 0
fi
echo "已启用 https://$domain。请从外部验证终端登录、自动续验和退出重登。"
renewal='请核对本机的 Certbot 自动续期任务。'
for timer in certbot.timer certbot-renew.timer snap.certbot.renew.timer; do
    if systemctl cat "$timer" >/dev/null 2>&1; then
        systemctl enable --now "$timer"
        renewal="已启用证书续期任务 $timer。"
        break
    fi
done
echo "$renewal"
echo '管理站点配置保持不变。'
