#!/usr/bin/env bash
# 支持 bash -c "$(curl ...)" 和已下载到本机的脚本。
set -euo pipefail

fail() {
    printf '安装中止。%s\n' "$1" >&2
    exit 1
}

check_docker() {
    local version names
    version=$(docker version --format '{{.Server.Version}}') ||
        fail '无法连接 Docker，请先检查 sudo systemctl status docker。'
    if [[ ! $version =~ ^([0-9]+)\. ]] || (( BASH_REMATCH[1] < 28 )); then
        fail '请先将 Docker Engine 升级到 28 或更高版本，以保护本机端口。'
    fi
    names=$(docker container ls -a --format '{{.Names}}')
    if grep -Fxq traaauth <<< "$names"; then
        fail '同名容器 traaauth 已存在，请先核对原部署。'
    fi
}

preflight() {
    local path listeners tool port
    if [[ ! -d /run/systemd/system ]] || ! command -v systemctl >/dev/null; then
        fail '自动安装需要运行中的 systemd。可在源码根目录用 sh server/start.sh 手动部署。'
    fi
    for tool in getent useradd nologin; do
        command -v "$tool" >/dev/null || fail "创建服务账户需要 $tool，请先安装。"
    done
    for path in "$home" "$unit" "$control" /run/traaauth; do
        [[ ! -e $path && ! -L $path ]] || fail "$path 已存在。已保留原部署，请用 sudo traaauth status 查看。"
    done
    if getent passwd traaauth >/dev/null || getent group traaauth >/dev/null; then
        fail '已有 traaauth 账户或用户组，已保留原部署。'
    fi
    for port in "$manage_port" "$public_port"; do
        if [[ ! $port =~ ^[1-9][0-9]{0,4}$ ]] || (( port > 65535 )); then
            fail '管理端口和授权端口须为 1 到 65535 的整数。'
        fi
    done
    [[ $manage_port != "$public_port" ]] || fail '管理端口和授权端口不能相同。'
    listeners=$(ss -Hltn "sport = :$manage_port or sport = :$public_port") ||
        fail '无法检查端口，请确认 ss 命令可用。'
    [[ -z $listeners ]] || fail "端口 $manage_port 或 $public_port 已被占用，请用 TRAAUTH_PORT 和 TRAAUTH_PUBLIC_PORT 指定空闲端口。"
    if ! $local_only; then
        for port in "$manage_port" "$public_port"; do
            [[ $port != 80 && $port != 18080 ]] || fail '公网管理需要保留 80 和 18080，请调整本机端口。'
        done
        listeners=$(ss -Hltnp 'sport = :80 or sport = :18080')
        if [[ -n $listeners ]] && grep -qv '"nginx"' <<< "$listeners"; then
            fail '80 或 18080 被其他程序占用。请先核对端口，或用 --local 保留已有代理。'
        fi
        [[ -z $(ss -Hltn 'sport = :18080') ]] || fail '公网管理端口 18080 已被占用。'
    fi
    if command -v docker >/dev/null; then
        check_docker
    else
        fail '请先安装并启动 Docker Engine 28 或更高版本（官方安装指引：https://docs.docker.com/engine/install/），再重新运行安装器。'
    fi
    if [[ -n $revision ]] && ! command -v git >/dev/null; then
        command -v apt-get >/dev/null || fail '从发布版安装需要 Git，请先安装 Git。'
        packages+=(git)
    fi
}

prepare_server() {
    local source=$stage/source root image
    local files=(.dockerignore LICENSE rust-toolchain.toml
        scripts/package_desktop.py scripts/TraaAuth.sh docs/NATIVE.md
        client/{src,assets,licenses,examples,app.rc,build.rs,Cargo.toml,Cargo.lock,clippy.toml,deny.toml}
        server/Dockerfile server/src sdk/lua sdk/c server/workbench server/templates server/start.sh server/run-container.sh
        server/deploy/{traaauth,traaauth.service,nginx.conf,https.sh,backup.sh})
    if [[ -n $revision ]]; then
        echo '正在获取服务端源码…'
        git init -q "$source"
        GIT_TERMINAL_PROMPT=0 git -C "$source" fetch -q --no-tags --depth=1 https://github.com/abrck/TraaAuth.git "$revision" ||
            fail '无法取得服务端源码，请检查服务器到 GitHub 的连接。'
        [[ $(git -C "$source" rev-parse FETCH_HEAD) == "$revision" ]] || fail '服务端版本不匹配。'
        git -C "$source" checkout -q FETCH_HEAD -- "${files[@]}"
        rm -rf -- "$source/.git"
    else
        root=$(cd "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
        mkdir "$source"
        (cd "$root" && cp -R --parents -- "${files[@]}" "$source")
    fi
    echo '正在构建服务端镜像，首次构建可能需要几分钟…'
    docker build -f "$source/server/Dockerfile" --iidfile "$source/server/image.id" "$source" ||
        fail '构建失败，请检查 Docker 和软件源连接后重试。'
    image=$(<"$source/server/image.id")
    [[ $image =~ ^sha256:[0-9a-f]{64}$ ]] || fail '构建未返回有效的镜像标识。'
    docker save -o "$source/server/image.tar" "$image"
}

install_service() {
    local source=$stage/source server=$stage/source/server uid gid token
    created_user=true
    useradd --system --user-group --no-create-home --shell "$(command -v nologin)" traaauth
    uid=$(id -u traaauth)
    gid=$(id -g traaauth)
    install -d -m 0700 -o "$uid" -g "$gid" "$server/data" "$server/resources"
    # 主工作台是在线编辑目录，原生源码与核心仅在显式开启维护时挂载。
    chown -R "$uid:$gid" "$server/workbench" "$source/client" "$server/src" "$server/templates"
    token=$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')
    [[ $token =~ ^[a-f0-9]{64}$ ]] || fail '管理令牌生成失败。'
    (
        umask 077
        printf 'TRAAUTH_USER=%s:%s\nTRAAUTH_TOKEN=%s\nTRAAUTH_PORT=%s\nTRAAUTH_PUBLIC_PORT=%s\n' \
            "$uid" "$gid" "$token" "$manage_port" "$public_port" > "$source/service.env"
    )
    chmod 0700 "$source"
    mv -T -- "$source" "$home"
    created_user=false
    install -D -m 0755 "$home/server/deploy/traaauth" "$control"
    install -m 0644 "$home/server/deploy/traaauth.service" "$unit"
    systemctl daemon-reload
    echo '正在启动 TraaAuth，等待健康检查…'
    # systemd 的 ExecStartPost 已等待容器健康检查通过。
    systemctl enable --now traaauth.service ||
        fail '文件与配置已保留。请运行 sudo traaauth logs 查看原因。'
    if $local_only; then
        echo "本机管理地址 http://127.0.0.1:$manage_port"
    elif ! "$control" https --manage-ip "$manage_ip"; then
        fail "本机服务已保留。修复后运行 sudo traaauth https --manage-ip $manage_ip，再用 sudo traaauth token 查看令牌。"
    fi
    echo '服务已就绪。'
    printf '管理令牌（请妥善保存）  %s\n' "$token" > /dev/tty
}

main() {
    local home=/opt/traaauth unit=/etc/systemd/system/traaauth.service control=/usr/local/bin/traaauth
    local manage_port=${TRAAUTH_PORT:-8080} public_port=${TRAAUTH_PUBLIC_PORT:-8081}
    local packages=() answer manage_ip local_only=false octet arg created_user=false
    local check=false
    for arg in "$@"; do
        case $arg in
            -h|--help) echo '用法：bash install.sh [--check] [--local]   默认配置公网 IPv4 HTTPS 管理。--check 只检查环境，--local 仅绑定本机。'; return ;;
            --check) check=true ;;
            --local) local_only=true ;;
            *) fail '用法：bash install.sh [--check] [--local]' ;;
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
        exec sudo --preserve-env=TRAAUTH_PORT,TRAAUTH_PUBLIC_PORT -- /bin/bash "$@"
    fi
    umask 022
    preflight
    echo "将安装至 $home，创建 traaauth 服务账户，并启用 Docker 和 TraaAuth 开机启动。"
    echo "管理端口 $manage_port 和授权端口 $public_port 只绑定本机，不修改 SSH 和防火墙。"
    if (( ${#packages[@]} )); then echo "将通过 APT 安装 ${packages[*]}。"; fi
    if ! $local_only; then
        echo '将配置 Nginx、curl 和 Certbot 5.4+，缺少的软件包将通过 APT 安装。TCP 80 用于证书签发和续期，TCP 18080 用于 HTTPS 管理，建议只允许管理电脑的公网 IP。'
    fi
    if $check; then return; fi
    if ! $local_only; then
        read -r -p '服务器公网 IPv4（不含端口）：' manage_ip </dev/tty || fail '请在交互终端输入公网 IPv4。'
        octet='(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
        [[ $manage_ip =~ ^($octet\.){3}$octet$ ]] || fail '请填写有效的 IPv4 地址。'
        echo "将为 https://$manage_ip:18080 申请证书。"
    fi
    if ! read -r -p '确认安装？[y/N] ' answer </dev/tty; then fail '请在交互终端中确认。'; fi
    case ${answer,,} in y|yes) ;; *) echo '已取消安装。'; return ;; esac
    if (( ${#packages[@]} )); then
        apt-get update
        apt-get install -y --no-remove "${packages[@]}"
    fi
    systemctl enable --now docker.service
    mkdir -p /opt
    stage=$(mktemp -d /opt/.traaauth-XXXXXXXX)
    trap 'rm -rf -- "$stage"; if [[ ${created_user:-false} == true ]]; then userdel traaauth 2>/dev/null || true; groupdel traaauth 2>/dev/null || true; fi' EXIT
    prepare_server
    if ! $local_only; then
        TRAAUTH_PORT=$manage_port bash "$stage/source/server/deploy/https.sh" --manage-ip "$manage_ip" --prepare
    fi
    install_service
}

# 发布时写入对应提交，源码版只读取同一份工作树。
revision=
if [[ ${BASH_SOURCE[0]:-$0} == "$0" ]]; then main "$@"; fi
