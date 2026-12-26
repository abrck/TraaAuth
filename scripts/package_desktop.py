"""Publish a standalone Windows executable or a portable Unix archive. Run with Python 3.11+ from Git Bash."""
from hashlib import file_digest
from pathlib import Path
import json
import os
import shutil
import platform
import re
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parent.parent
HOST = ROOT / "client"
DIST = ROOT / "dist"


def cargo(*args, env=None):
    return subprocess.check_output(["cargo", *args], cwd=HOST, encoding="utf-8", env=env)


def build(report):
    env = dict(os.environ, TRAAUTH_DEPENDENCY_REPORT=str(report))
    events = cargo("build", "--release", "--locked", "--message-format=json-render-diagnostics", env=env)
    for line in reversed(events.splitlines()):
        event = json.loads(line)
        if event.get("executable") and event["target"]["name"] == "TraaAuth":
            return Path(event["executable"])
    raise RuntimeError("没有找到原生客户端的编译结果")


def dependencies():
    tree = cargo("tree", "--locked", "--edges", "normal", "--prefix", "none",
                 "--format", "{p}|{l}|{r}")
    records = sorted({line.removesuffix(" (*)") for line in tree.splitlines()
                      if not line.startswith("traaauth ")})
    for entry in records:
        name = entry.split(" ", 1)[0].lower()
        if name.startswith(("tauri", "wry", "webkit", "webview", "electron", "chromium", "mlua", "luajit-src", "lua-src")):
            raise RuntimeError(f"桌面客户端意外依赖了 {name}")
    return ("Package | License | Repository\n" + "\n".join(records) + "\n").encode()


def publish_windows(binary, temp, manifest):
    if binary.name != "TraaAuth.exe" or binary.is_symlink() or not binary.resolve(strict=True).is_relative_to(ROOT):
        raise RuntimeError("原生构建结果与 Windows 目标不匹配")
    standalone = temp / "single"
    standalone.mkdir()
    exe = standalone / binary.name
    shutil.copy2(binary, exe)
    # 在只有一个文件的目录运行产物，核对随程序提供的许可和依赖清单。
    output = subprocess.check_output([exe, "--licenses"], cwd=standalone, timeout=15)
    if (manifest not in output or (ROOT / "LICENSE").read_bytes() not in output
            or list(standalone.iterdir()) != [exe]):
        raise RuntimeError("单文件程序的内置许可、依赖或目录检查失败")
    dest = DIST / binary.name
    exe.replace(dest)
    return dest


def publish_archive(binary, manifest):
    files = {
        binary.name: binary,
        "LICENSE": ROOT / "LICENSE",
        "TraaAuth.sh": ROOT / "scripts/TraaAuth.sh",
        "Cargo.lock": HOST / "Cargo.lock",
    }
    for name in ("Apache-2.0", "Lucide"):
        files[f"licenses/{name}.txt"] = HOST / "licenses" / f"{name}.txt"

    # 只打包清单中的文件，排除工作台、软件项目、用户偏好和构建缓存。
    dest = DIST / f"TraaAuth-{platform.system()}-portable.zip"
    with tempfile.TemporaryDirectory(dir=DIST) as tmp:
        # F1 手册来自服务器。便携包内的离线文档只保留文内跳转。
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
            out.writestr("TraaAuth/DEPENDENCIES.txt", manifest)
        with zipfile.ZipFile(archive) as check:
            if bad := check.testzip():
                raise RuntimeError(f"压缩包成员损坏 {bad}")
        archive.replace(dest)
    return dest


def main():
    DIST.mkdir(exist_ok=True)
    manifest = dependencies()
    with tempfile.TemporaryDirectory(dir=DIST) as stage:
        temp = Path(stage)
        report = temp / "dependencies.txt"
        report.write_bytes(manifest)
        binary = build(report)
        if platform.system() == "Windows":
            dest = publish_windows(binary, temp, manifest)
        else:
            dest = publish_archive(binary, manifest)
    with dest.open("rb") as artifact:
        digest = file_digest(artifact, "sha256").hexdigest()
    (DIST / "SHA256SUMS").write_text(f"{digest}  {dest.name}\n", encoding="ascii", newline="\n")
    print(dest, dest.stat().st_size, "bytes", digest)


if __name__ == "__main__":
    main()
