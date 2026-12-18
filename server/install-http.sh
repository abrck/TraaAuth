#!/bin/sh
set -eu
cd "$(dirname "$0")"
version=1.9.1
checksum=121aaa4c5b54ace041c0f537586f514b635b17af485efaac81cf0bb26ae072de
mkdir -p .deps
archive=${1:-.deps/http-$version.tgz}
if [ ! -f "$archive" ]; then
    curl -fLsS "https://codeload.github.com/tarantool/http/tar.gz/refs/tags/$version" -o "$archive"
fi
printf '%s  %s\n' "$checksum" "$archive" | sha256sum -c -
tar -xzf "$archive" -C .deps --strip-components=1 "http-$version/http" "http-$version/LICENSE"
include=${LUAJIT_INCLUDE:-/usr/include/luajit-2.1}
cc -O2 -shared -fPIC -I"$include" .deps/http/lib.c -o .deps/http/lib.so
