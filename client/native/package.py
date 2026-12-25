"""Build an offline desktop archive. Run with Python 3.11+ from Git Bash."""
from hashlib import file_digest
from pathlib import Path
import json
import platform
import re
import subprocess
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DIST = HERE / "dist"


def cargo(*args):
    return subprocess.check_output(["cargo", *args], cwd=HERE, encoding="utf-8")


def build():
    events = cargo("build", "--release", "--locked", "--message-format=json-render-diagnostics")
    for line in reversed(events.splitlines()):
        event = json.loads(line)
        if event.get("executable") and event["target"]["name"] == "TraaAuth":
            return Path(event["executable"])
    raise RuntimeError("没有找到原生客户端的编译结果")


def dependencies():
    tree = cargo("tree", "--locked", "--offline", "--edges", "normal", "--prefix", "none",
                 "--format", "{p}|{l}|{r}")
    records = sorted({line.removesuffix(" (*)") for line in tree.splitlines()
                      if not line.startswith("traaauth ")})
    for entry in records:
        name = entry.split(" ", 1)[0].lower()
        if name.startswith(("tauri", "wry", "webkit", "webview", "electron", "chromium")):
            raise RuntimeError(f"桌面客户端意外依赖了 {name}")
    return ("Package | License | Repository\n" + "\n".join(records) + "\n").encode()


def main():
    binary = build()
    manifest = dependencies()
    files = {
        binary.name: binary,
        "LICENSE": ROOT / "LICENSE",
        "TraaAuth.sh": ROOT / "server/deploy/TraaAuth.sh",
        "Cargo.lock": HERE / "Cargo.lock",
    }
    for name in ("src/App.json", "lua/commands.lua"):
        files["workspace/" + name] = HERE / "workspace" / name
    for name in ("Apache-2.0", "LuaJIT", "Lucide", "mlua"):
        files[f"licenses/{name}.txt"] = HERE / "licenses" / f"{name}.txt"

    # 逐项打包，绝不遍历运行中的工作区、.local、软件项目或构建缓存。
    dest = DIST / f"TraaAuth-{platform.system()}-portable.zip"
    DIST.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DIST) as tmp:
        # F1 帮助已编入程序，离线手册只保留文内跳转。
        source = ROOT / "docs/NATIVE.md"
        if source.resolve(strict=True) != source:
            raise RuntimeError("拒绝从链接读取离线手册")
        manual = source.read_text(encoding="utf-8")
        guide = Path(tmp) / "NATIVE.md"
        guide.write_text(re.sub(r"\[([^\]]+)\]\((?!#)[^)]+\)", r"\1", manual), encoding="utf-8", newline="\n")
        files["NATIVE.md"] = guide
        archive = Path(tmp) / dest.name
        with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as out:
            for name, path in files.items():
                if not path.resolve(strict=True).is_relative_to(ROOT) or path.is_symlink():
                    raise RuntimeError(f"拒绝打包工作区以外的文件 {name}")
                out.write(path, "TraaAuth/" + name)
            out.writestr("TraaAuth/workspace/resources/", b"")
            out.writestr("TraaAuth/DEPENDENCIES.txt", manifest)
        with zipfile.ZipFile(archive) as check:
            if bad := check.testzip():
                raise RuntimeError(f"压缩包成员损坏 {bad}")
        archive.replace(dest)
    with dest.open("rb") as archive:
        digest = file_digest(archive, "sha256").hexdigest()
    (DIST / "SHA256SUMS").write_text(f"{digest}  {dest.name}\n", encoding="ascii", newline="\n")
    print(dest, dest.stat().st_size, "bytes", digest)


if __name__ == "__main__":
    main()
