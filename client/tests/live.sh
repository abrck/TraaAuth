#!/usr/bin/env bash
# 在同一个平台先检查独立窗口，再用临时服务联调。
set -euo pipefail
cd "$(dirname -- "$0")/.."
if (( $# )); then
    exec bash ../server/tests/live.sh "$@"
fi
if command -v cargo.exe >/dev/null && [[ $PWD == /mnt/* ]]; then
    cargo.exe test --release --locked live::windows -- --ignored --exact --nocapture
else
    cargo test --release --locked live::windows -- --ignored --exact --nocapture
fi
exec bash ../server/tests/live.sh
