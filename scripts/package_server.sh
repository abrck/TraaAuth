#!/usr/bin/env bash
# 固定到本次发布的提交与标签，生成 install.sh、TraaAuth-SDK.zip、docker-compose.yml 与校验和。
set -euo pipefail
if [[ $# -lt 2 || $# -gt 3 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
    echo '用法：bash scripts/package_server.sh 提交完整哈希 输出目录 [发布标签]' >&2
    exit 2
fi
revision=$1
output=$(realpath -m -- "$2")
release_tag=${3:-}
mkdir -p "$output"
stage=$(mktemp -d "$output/.release-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cd "$(dirname -- "$0")/.."
sed -e "s/^revision=$/revision=$revision/" -e "s/^release_tag=$/release_tag=$release_tag/" \
    server/install.sh > "$stage/install.sh"
grep -Fxq "revision=$revision" "$stage/install.sh"
if [[ -n $release_tag ]]; then
    grep -Fxq "release_tag=$release_tag" "$stage/install.sh"
fi
sdk=(LICENSE server/deploy/nginx.conf sdk/c/{CMakeLists.txt,README.md,include/*.h,include/traaauth/*.h,include/traaauth/vendor/*.h,examples/*.c,examples/*.h,tests/*.c})
mkdir "$stage/TraaAuth"
for file in "${sdk[@]}"; do
    [[ -f $file && $(realpath -- "$file") == "$PWD/$file" ]] || { echo "缺少文件或发现链接 $file" >&2; exit 1; }
done
cp --parents -- "${sdk[@]}" "$stage/TraaAuth"
# 只在完整仓库中提供依赖服务端测试目录的操作步骤。
sed -i '/^## Live Server Integration/,$d' "$stage/TraaAuth/sdk/c/README.md"
cp docker-compose.yml "$stage/docker-compose.yml"
cp .env.example "$stage/env.example"
if [[ -n $release_tag ]]; then
    sed -i "s|ghcr.io/abrck/traaauth:latest|ghcr.io/abrck/traaauth:$release_tag|g" \
        "$stage/docker-compose.yml" "$stage/env.example"
fi
(
    cd "$stage"
    zip -q -r TraaAuth-SDK.zip TraaAuth
    sha256sum install.sh TraaAuth-SDK.zip docker-compose.yml env.example > SHA256SUMS
)
mv -- "$stage"/{install.sh,TraaAuth-SDK.zip,docker-compose.yml,env.example,SHA256SUMS} "$output/"
