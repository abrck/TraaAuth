#!/usr/bin/env bash
# 在同一个平台先检查独立窗口，再用临时服务联调。
set -euo pipefail
cd "$(dirname -- "$0")/.."
if (( $# )); then
    exec bash ../server/tests/live.sh "$@"
fi
log=$(mktemp)
trap 'rm -f "$log"' EXIT
if command -v cargo.exe >/dev/null && [[ $PWD == /mnt/* ]]; then
    cargo.exe test --release --locked live::windows -- --ignored --exact --nocapture 2>&1 | tee "$log"
else
    cargo test --release --locked live::windows -- --ignored --exact --nocapture 2>&1 | tee "$log"
fi
grep -q 'test result: ok. 1 passed;' "$log" || {
    echo "live::windows 未实际运行 1 个测试，请检查测试名与过滤条件" >&2
    exit 1
}
rm -f "$log"
trap - EXIT
exec bash ../server/tests/live.sh
