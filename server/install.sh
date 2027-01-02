#!/usr/bin/env bash
# 支持交互式一键安装与非交互自动化部署，兼容发布版（优先拉取 GHCR 预构建镜像）与源码目录。
set -euo pipefail

fail() {
    printf '安装中止。%s\n' "$1" >&2
    exit 1
}

valid_port() {
    [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && (( $1 >= 1 && $1 <= 65535 ))
}

port_in_use() {
    [[ -n $(ss -Hltn "sport = :$1" 2>/dev/null || true) ]]
}

suggest_free_port() {
    local candidate=$1 avoid=${2:-0}
    while (( candidate <= 65535 )); do
        if (( candidate != avoid )) && ! port_in_use "$candidate"; then
            printf '%s' "$candidate"
            return
        fi
        candidate=$((candidate + 1))
    done
    printf '%s' "$1"
}

random_password() {
    if command -v openssl >/dev/null 2>&1; then
        openssl rand -base64 24 | tr -dc 'A-Za-z0-9@#%+=_-' | head -c 20
    else
        LC_ALL=C tr -dc 'A-Za-z0-9@#%+=_-' </dev/urandom | head -c 20
    fi
}

json_escape() {
    local s=$1
    s=${s//\\/\\\\}
    s=${s//\"/\\\"}
    printf '%s' "$s"
}

check_docker() {
    local version names
    version=$(docker version --format '{{.Server.Version}}') ||
        fail '无法连接 Docker，请先检查 sudo systemctl status docker。'
    if [[ ! $version =~ ^([0-9]+)\. ]] || (( BASH_REMATCH[1] < 24 )); then
        fail '请先将 Docker Engine 升级到 24 或更高版本。'
    fi
    names=$(docker container ls -a --format '{{.Names}}')
    if grep -Fxq traaauth <<< "$names"; then
        fail '同名容器 traaauth 已存在，请先核对原部署。'
    fi
}

preflight_base() {
    local path tool
    if [[ ! -d /run/systemd/system ]] || ! command -v systemctl >/dev/null; then
        fail '自动安装需要运行中的 systemd。也可使用 docker compose up -d 部署。'
    fi
    for tool in getent useradd nologin ss curl; do
        command -v "$tool" >/dev/null || fail "安装需要 $tool，请先安装。"
    done
    for path in "$home" "$unit" "$control"; do
        [[ ! -e $path && ! -L $path ]] || fail "$path 已存在。已保留原部署，请用 sudo traaauth status 查看。"
    done
    if getent passwd traaauth >/dev/null || getent group traaauth >/dev/null; then
        fail '已有 traaauth 账户或用户组，已保留原部署。'
    fi
    if command -v docker >/dev/null; then
        check_docker
    else
        fail '请先安装并启动 Docker Engine（官方指引：https://docs.docker.com/engine/install/），再重新运行安装器。'
    fi
    if [[ -n $revision ]] && ! command -v git >/dev/null; then
        command -v apt-get >/dev/null || fail '获取模板与部署脚本需要 Git，请先安装 Git。'
        packages+=(git)
    fi
}

validate_ports() {
    valid_port "$manage_port" || fail '管理端口须为 1 到 65535 的整数。'
    valid_port "$public_port" || fail '授权端口须为 1 到 65535 的整数。'
    [[ $manage_port != "$public_port" ]] || fail '管理端口和授权端口不能相同。'
    ! port_in_use "$manage_port" || fail "管理端口 $manage_port 已被占用，请更换其他端口。"
    ! port_in_use "$public_port" || fail "授权端口 $public_port 已被占用，请更换其他端口。"
    if [[ $expose_mode == domain || $expose_mode == ip ]]; then
        valid_port "$manage_tls_port" || fail '公网 HTTPS 管理端口须为 1 到 65535 的整数。'
        (( manage_tls_port != 80 )) || fail 'HTTPS 管理端口不能与 ACME 验证端口 80 相同。'
        [[ $manage_port != 80 && $public_port != 80 ]] || fail '启用自动 HTTPS 需保留 80 端口用于证书签发。'
        [[ $manage_port != "$manage_tls_port" && $public_port != "$manage_tls_port" ]] ||
            fail "本机端口不能与 HTTPS 管理端口 $manage_tls_port 相同。"
        local listeners
        listeners=$(ss -Hltnp "sport = :80 or sport = :$manage_tls_port")
        if [[ -n $listeners ]] && grep -qv '"nginx"' <<< "$listeners"; then
            fail "80 或 $manage_tls_port 被其他程序占用，请先调整端口或改用本机/反代模式。"
        fi
        if [[ $expose_mode == ip ]]; then
            ! port_in_use "$manage_tls_port" || fail "公网管理端口 $manage_tls_port 已被占用。"
        fi
    fi
}

prompt_interactive() {
    local default_manage default_public input_port mode_choice pass1 pass2 octet
    default_manage=$(suggest_free_port "$manage_port")
    default_public=$(suggest_free_port "$public_port" "$default_manage")

    echo ''
    echo '=== 1. 端口配置 ==='
    while true; do
        read -r -p "本机管理端与 WebUI 端口 [$default_manage]：" input_port </dev/tty || fail '请在交互终端运行，或使用 --non-interactive。'
        manage_port=${input_port:-$default_manage}
        if ! valid_port "$manage_port"; then
            echo '  端口须为 1–65535 的整数，请重新输入。'
        elif port_in_use "$manage_port"; then
            echo "  端口 $manage_port 已被占用，请更换其他端口。"
        else
            break
        fi
    done

    default_public=$(suggest_free_port "$public_port" "$manage_port")
    while true; do
        read -r -p "终端公开授权端口 [$default_public]：" input_port </dev/tty || fail '请在交互终端运行。'
        public_port=${input_port:-$default_public}
        if ! valid_port "$public_port"; then
            echo '  端口须为 1–65535 的整数，请重新输入。'
        elif [[ $public_port == "$manage_port" ]]; then
            echo '  授权端口不能与管理端口相同，请重新输入。'
        elif port_in_use "$public_port"; then
            echo "  端口 $public_port 已被占用，请更换其他端口。"
        else
            break
        fi
    done

    if ! $local_only; then
        echo ''
        echo '=== 2. 网络暴露方式 ==='
        echo '  1) 本机 / 已有反向代理模式（推荐，适配 Nginx / Caddy / 1Panel / Cloudflare）'
        echo '  2) 管理域名自动 HTTPS（需域名已解析到本机，自动签发 Let'\''s Encrypt 证书）'
        echo '  3) 公网 IPv4 自动 HTTPS（需 Certbot 5.4+，签发短生命周期 IP 证书）'
        read -r -p '请选择部署方式 [1]：' mode_choice </dev/tty || fail '请在交互终端运行。'
        case ${mode_choice:-1} in
            1)
                expose_mode=local
                read -r -p "公开授权端口 $public_port 是否对外监听 0.0.0.0？[Y/n] " answer </dev/tty || answer=y
                case ${answer,,} in n|no) public_bind=127.0.0.1 ;; *) public_bind=0.0.0.0 ;; esac
                ;;
            2)
                expose_mode=domain
                public_bind=127.0.0.1
                read -r -p '管理域名（如 panel.example.com）：' manage_target </dev/tty || fail '请输入管理域名。'
                manage_target=${manage_target,,}
                [[ ${#manage_target} -le 253 && $manage_target =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$ ]] ||
                    fail '域名格式无效。'
                read -r -p 'HTTPS 管理监听端口 [443]：' input_port </dev/tty || input_port=443
                manage_tls_port=${input_port:-443}
                ;;
            3)
                expose_mode=ip
                public_bind=127.0.0.1
                read -r -p '服务器公网 IPv4（不含端口）：' manage_target </dev/tty || fail '请输入公网 IPv4。'
                octet='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
                [[ $manage_target =~ ^($octet\.){3}$octet$ ]] || fail '请填写有效的 IPv4 地址。'
                local default_tls
                default_tls=$(suggest_free_port "${manage_tls_port:-18080}")
                read -r -p "HTTPS 管理监听端口 [$default_tls]：" input_port </dev/tty || input_port=$default_tls
                manage_tls_port=${input_port:-$default_tls}
                ;;
            *) fail '无效选择，请输入 1、2 或 3。' ;;
        esac
    else
        expose_mode=local
        public_bind=127.0.0.1
    fi

    echo ''
    echo '=== 3. 初始超级管理员账户 ==='
    while true; do
        read -r -p "管理员账号 [${admin_user:-admin}]：" input_user </dev/tty || fail '请在交互终端运行。'
        admin_user=${input_user:-${admin_user:-admin}}
        if [[ $admin_user =~ ^[A-Za-z0-9._-]{2,48}$ ]]; then
            break
        fi
        echo '  账号需为 2–48 位字母、数字、点、下划线或连字符。'
    done

    if [[ -z $admin_pass ]]; then
        while true; do
            read -r -s -p '管理员密码（8–128 位，直接回车自动生成高强度随机密码）：' pass1 </dev/tty || fail '请在交互终端运行。'
            echo ''
            if [[ -z $pass1 ]]; then
                admin_pass=$(random_password)
                generated_pass=true
                echo '  已自动生成 20 位高强度随机密码（安装完成后显示一次）。'
                break
            fi
            if (( ${#pass1} < 8 || ${#pass1} > 128 )); then
                echo '  密码长度须为 8–128 个字符，请重新输入。'
                continue
            fi
            read -r -s -p '再次确认密码：' pass2 </dev/tty || fail '请在交互终端运行。'
            echo ''
            if [[ $pass1 != "$pass2" ]]; then
                echo '  两次输入的密码不一致，请重新输入。'
                continue
            fi
            admin_pass=$pass1
            break
        done
    fi
}

prepare_server() {
    local source=$stage/source root image prebuilt=''
    local files=(.dockerignore LICENSE
        client/{src,assets,licenses,package.json,package-lock.json,components.json,electron.vite.config.ts,vite.shared.ts,vite.sandbox.config.ts,vite.web.config.ts,tsconfig.json,tsconfig.node.json,tsconfig.web.json,vitest.config.ts}
        server/Dockerfile server/src sdk/c server/templates server/start.sh server/run-container.sh
        server/deploy/{traaauth,traaauth.service,nginx.conf,https.sh,backup.sh})
    if [[ -n $revision ]]; then
        echo '正在获取服务端模板与运维脚本…'
        git init -q "$source"
        GIT_TERMINAL_PROMPT=0 git -C "$source" fetch -q --no-tags --depth=1 https://github.com/abrck/TraaAuth.git "$revision" ||
            fail '无法取得服务端文件，请检查服务器到 GitHub 的连接。'
        [[ $(git -C "$source" rev-parse FETCH_HEAD) == "$revision" ]] || fail '服务端版本不匹配。'
        git -C "$source" checkout -q FETCH_HEAD -- "${files[@]}"
        rm -rf -- "$source/.git"
    else
        root=$(cd "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
        mkdir "$source"
        (cd "$root" && cp -R --parents -- "${files[@]}" "$source")
    fi

    if [[ -n $release_tag && ${force_build:-false} != true ]]; then
        prebuilt="ghcr.io/abrck/traaauth:$release_tag"
        echo "正在拉取预构建镜像 $prebuilt …"
        if docker pull "$prebuilt"; then
            image=$(docker image inspect --format '{{.Id}}' "$prebuilt")
            printf '%s\n' "$image" > "$source/server/image.id"
        else
            echo '预构建镜像拉取失败，将自动回退为本地源码构建…'
            prebuilt=''
        fi
    fi

    if [[ -z $prebuilt ]]; then
        echo '正在构建服务端镜像（含同源 WebUI），首次构建可能需要几分钟…'
        docker build -f "$source/server/Dockerfile" --iidfile "$source/server/image.id" "$source" ||
            fail '构建失败，请检查 Docker 和软件源连接后重试。'
        image=$(<"$source/server/image.id")
    fi
    [[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || fail '镜像标识无效。'
    docker save -o "$source/server/image.tar" "$image"
}

bootstrap_admin() {
    if [[ -z $admin_user || -z $admin_pass ]]; then
        return
    fi
    echo "正在初始化超级管理员 $admin_user …"
    local payload http_code
    payload=$(printf '{"username":"%s","password":"%s"}' \
        "$(json_escape "$admin_user")" "$(json_escape "$admin_pass")")
    http_code=$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' \
        -X POST -H 'Content-Type: application/json' --data-binary @- \
        "http://127.0.0.1:$manage_port/api/auth/setup" <<< "$payload") ||
        fail '调用初始化接口失败，请运行 sudo traaauth logs 排查。'
    if [[ $http_code != 200 ]]; then
        fail "初始化超级管理员失败（HTTP $http_code），请运行 sudo traaauth logs 排查。"
    fi
}

install_service() {
    local source=$stage/source server=$stage/source/server uid gid
    created_user=true
    useradd --system --user-group --no-create-home --shell "$(command -v nologin)" traaauth
    uid=$(id -u traaauth)
    gid=$(id -g traaauth)
    install -d -m 0700 -o "$uid" -g "$gid" "$server/data" "$server/resources"
    chown -R "$uid:$gid" "$source/client" "$server/src" "$server/templates"
    (
        umask 077
        cat > "$source/service.env" <<EOF
TRAAUTH_USER=$uid:$gid
TRAAUTH_BIND=127.0.0.1
TRAAUTH_PORT=$manage_port
TRAAUTH_PUBLIC_BIND=$public_bind
TRAAUTH_PUBLIC_PORT=$public_port
TRAAUTH_TLS_PORT=$manage_tls_port
EOF
    )
    chmod 0700 "$source"
    mv -T -- "$source" "$home"
    created_user=false
    install -D -m 0755 "$home/server/deploy/traaauth" "$control"
    install -m 0644 "$home/server/deploy/traaauth.service" "$unit"
    systemctl daemon-reload
    echo '正在启动 TraaAuth，等待健康检查…'
    systemctl enable --now traaauth.service ||
        fail '文件与配置已保留。请运行 sudo traaauth logs 查看原因。'
    bootstrap_admin

    if [[ $expose_mode == domain ]]; then
        "$control" https --manage-domain "$manage_target" --manage-port "$manage_tls_port" ||
            fail "本机服务已保留。修复后运行 sudo traaauth https --manage-domain $manage_target --manage-port $manage_tls_port。"
    elif [[ $expose_mode == ip ]]; then
        "$control" https --manage-ip "$manage_target" --manage-port "$manage_tls_port" ||
            fail "本机服务已保留。修复后运行 sudo traaauth https --manage-ip $manage_target --manage-port $manage_tls_port。"
    fi

    echo ''
    echo '=================================================='
    echo '  TraaAuth 安装完成并已启动'
    echo '=================================================='
    if [[ $expose_mode == domain || $expose_mode == ip ]]; then
        local suffix=$([[ $manage_tls_port == 443 ]] && echo '' || echo ":$manage_tls_port")
        echo "  管理与 WebUI ：https://$manage_target$suffix"
    else
        echo "  管理与 WebUI ：http://127.0.0.1:$manage_port（仅本机监听，建议通过反代 TLS 暴露）"
    fi
    echo "  终端授权监听 ：http://$public_bind:$public_port"
    if [[ -n $admin_user && -n $admin_pass ]]; then
        echo "  超级管理员   ：$admin_user"
        if $generated_pass; then
            echo "  初始随机密码 ：$admin_pass   （请立即妥善保存，不会再次显示）"
        else
            echo '  初始密码     ：已设置为你刚刚输入的密码'
        fi
    else
        echo '  管理员状态   ：尚未初始化，请访问管理地址或查看 sudo traaauth logs 获取一次性 Setup Token'
    fi
    echo '--------------------------------------------------'
    echo '  常用运维命令 ：sudo traaauth info | logs | reset-password | port | update | backup'
    echo '=================================================='
}

main() {
    local home=/opt/traaauth unit=/etc/systemd/system/traaauth.service control=/usr/local/bin/traaauth
    local manage_port=${TRAAUTH_PORT:-8080} public_port=${TRAAUTH_PUBLIC_PORT:-8081}
    local public_bind=${TRAAUTH_PUBLIC_BIND:-127.0.0.1}
    local manage_tls_port=${TRAAUTH_TLS_PORT:-18080}
    local admin_user=${TRAAUTH_ADMIN_USER:-} admin_pass=${TRAAUTH_ADMIN_PASS:-}
    local generated_pass=false
    local packages=() answer manage_target='' expose_mode=local
    local local_only=false non_interactive=false check=false force_build=false created_user=false arg
    for arg in "$@"; do
        case $arg in
            -h|--help)
                cat <<'HELP'
用法：bash install.sh [选项]
  --check            仅检查环境与端口
  --local            仅绑定本机回环（跳过公网 HTTPS 选项）
  --build            跳过预构建镜像拉取，强制从源码本地构建
  --non-interactive  非交互模式（通过 TRAAUTH_PORT / TRAAUTH_PUBLIC_PORT / TRAAUTH_ADMIN_USER / TRAAUTH_ADMIN_PASS 配置）
HELP
                return ;;
            --check) check=true ;;
            --local) local_only=true ;;
            --build) force_build=true ;;
            --non-interactive) non_interactive=true ;;
            *) fail '用法：bash install.sh [--check] [--local] [--build] [--non-interactive]' ;;
        esac
    done
    if [[ -z $revision && ( -n ${BASH_EXECUTION_STRING:-} || ! -f ${BASH_SOURCE[0]:-} ) ]]; then
        fail '请使用发布页的安装命令，或在完整源码中运行 bash server/install.sh。'
    fi
    if (( EUID != 0 )); then
        command -v sudo >/dev/null || fail '需要 root 或 sudo 权限。'
        if [[ -n ${BASH_EXECUTION_STRING:-} ]]; then
            set -- -c "$BASH_EXECUTION_STRING" install.sh "$@"
        else
            set -- "$0" "$@"
        fi
        exec sudo --preserve-env=TRAAUTH_PORT,TRAAUTH_PUBLIC_PORT,TRAAUTH_PUBLIC_BIND,TRAAUTH_TLS_PORT,TRAAUTH_ADMIN_USER,TRAAUTH_ADMIN_PASS -- /bin/bash "$@"
    fi
    umask 022
    preflight_base
    if $check; then
        validate_ports
        echo "环境检查通过：管理端口 $manage_port，授权端口 $public_port。"
        return
    fi
    if ! $non_interactive; then
        prompt_interactive
    fi
    validate_ports

    echo ''
    echo "安装目录：$home | 管理端口：127.0.0.1:$manage_port | 授权端口：$public_bind:$public_port"
    if [[ $expose_mode == domain ]]; then
        echo "公网 HTTPS 管理：https://$manage_target:$manage_tls_port（管理域名证书）"
    elif [[ $expose_mode == ip ]]; then
        echo "公网 HTTPS 管理：https://$manage_target:$manage_tls_port（公网 IPv4 证书）"
    fi
    if (( ${#packages[@]} )); then echo "将通过 APT 安装 ${packages[*]}。"; fi
    if ! $non_interactive; then
        read -r -p '确认开始安装？[Y/n] ' answer </dev/tty || fail '请在交互终端中确认。'
        case ${answer,,} in ''|y|yes) ;; *) echo '已取消安装。'; return ;; esac
    fi
    if (( ${#packages[@]} )); then
        apt-get update
        apt-get install -y --no-remove "${packages[@]}"
    fi
    systemctl enable --now docker.service
    mkdir -p /opt
    stage=$(mktemp -d /opt/.traaauth-XXXXXXXX)
    trap 'rm -rf -- "$stage"; if [[ ${created_user:-false} == true ]]; then userdel traaauth 2>/dev/null || true; groupdel traaauth 2>/dev/null || true; fi' EXIT
    prepare_server
    if [[ $expose_mode == domain ]]; then
        TRAAUTH_PORT=$manage_port bash "$stage/source/server/deploy/https.sh" --manage-domain "$manage_target" --manage-port "$manage_tls_port" --prepare
    elif [[ $expose_mode == ip ]]; then
        TRAAUTH_PORT=$manage_port bash "$stage/source/server/deploy/https.sh" --manage-ip "$manage_target" --manage-port "$manage_tls_port" --prepare
    fi
    install_service
}

# 发布时写入对应提交与标签，源码版只读取同一份工作树。
revision=
release_tag=
if [[ ${BASH_SOURCE[0]:-$0} == "$0" ]]; then main "$@"; fi
