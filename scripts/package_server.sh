#!/usr/bin/env bash
# 固定到本次发布的提交。服务端通过 Git 获取，只有终端开发套件需要 ZIP。
set -euo pipefail
if [[ $# != 2 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
    echo '用法：bash scripts/package_server.sh 提交完整哈希 输出目录' >&2
    exit 2
fi
revision=$1
output=$(realpath -m -- "$2")
mkdir -p "$output"
stage=$(mktemp -d "$output/.release-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cd "$(dirname -- "$0")/.."
sed "s/^revision=$/revision=$revision/" server/install.sh > "$stage/install.sh"
grep -Fxq "revision=$revision" "$stage/install.sh"
sdk=(LICENSE docs/LUA-SDK.md server/deploy/nginx.conf sdk/lua/*.lua
    sdk/c/{CMakeLists.txt,README.md,include/*.h,include/traaauth/*.h,examples/*.c,examples/*.h,tests/*.c})
mkdir "$stage/TraaAuth"
for file in "${sdk[@]}"; do
    [[ -f $file && $(realpath -- "$file") == "$PWD/$file" ]] || { echo "缺少文件或发现链接 $file" >&2; exit 1; }
done
cp --parents -- "${sdk[@]}" "$stage/TraaAuth"
# 只在完整仓库中提供依赖服务端测试目录的操作步骤。
sed -i '/^## 开发验证$/,$d' "$stage/TraaAuth/docs/LUA-SDK.md"
sed -i '/^完整源码另可通过/,$d' "$stage/TraaAuth/sdk/c/README.md"
(
    cd "$stage"
    zip -q -r TraaAuth-SDK.zip TraaAuth
    sha256sum install.sh TraaAuth-SDK.zip > SHA256SUMS
)
mv -- "$stage"/{install.sh,TraaAuth-SDK.zip,SHA256SUMS} "$output/"
