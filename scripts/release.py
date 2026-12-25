"""版本号与发布校验。用法：python scripts/release.py bump X.Y.Z | verify vX.Y.Z"""
from datetime import date
from pathlib import Path
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
CARGO = ROOT / "client/native/Cargo.toml"
LOCK = ROOT / "client/native/Cargo.lock"
CHANGELOG = ROOT / "CHANGELOG.md"

SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")


def read(path):
    return path.read_text(encoding="utf-8")


def write(path, text):
    path.write_text(text, encoding="utf-8", newline="\n")


def cargo_version_entry():
    match = re.search(r'^version = "([^"]+)"$', read(CARGO), re.MULTILINE)
    if not match:
        raise SystemExit("client/native/Cargo.toml 缺少 version")
    return match


def lock_version_entry():
    match = re.search(
        r'\[\[package\]\]\nname = "traaauth"\nversion = "([^"]+)"', read(LOCK)
    )
    if not match:
        raise SystemExit("client/native/Cargo.lock 缺少 traaauth 条目")
    return match


def bump(version):
    if not SEMVER.match(version):
        raise SystemExit(f"版本必须形如 X.Y.Z：{version}")
    cargo = cargo_version_entry()
    current = cargo[1]
    if version == current:
        raise SystemExit(f"版本已是 {version}")
    if tuple(map(int, version.split("."))) < tuple(map(int, current.split("."))):
        raise SystemExit(f"版本 {version} 低于当前版本 {current}，不允许降级")

    changelog = read(CHANGELOG)
    marker = "## [未发布]\n"
    if marker not in changelog:
        raise SystemExit("CHANGELOG.md 缺少「## [未发布]」段")
    if re.search(rf"^## \[{re.escape(version)}\]", changelog, re.MULTILINE):
        raise SystemExit(f"CHANGELOG.md 已包含 {version}")

    lock = lock_version_entry()
    for path, entry in ((CARGO, cargo), (LOCK, lock)):
        start, end = entry.span(1)
        write(path, entry.string[:start] + version + entry.string[end:])
    write(
        CHANGELOG,
        changelog.replace(
            marker, f"{marker}\n## [{version}] - {date.today().isoformat()}\n", 1
        ),
    )
    print(f"已更新版本为 {version}，请检查差异后提交并推送 v{version} 标签")


def verify(tag):
    if not tag.startswith("v") or not SEMVER.match(tag[1:]):
        raise SystemExit(f"标签必须形如 vX.Y.Z：{tag}")
    version = tag[1:]
    problems = []
    for path, entry in ((CARGO, cargo_version_entry()), (LOCK, lock_version_entry())):
        if entry[1] != version:
            name = path.relative_to(ROOT).as_posix()
            problems.append(f"{name} 版本为 {entry[1]}，与标签 {tag} 不一致")
    if not re.search(
        rf"^## \[{re.escape(version)}\]", read(CHANGELOG), re.MULTILINE
    ):
        problems.append(f"CHANGELOG.md 缺少 {version} 的条目")
    origin = subprocess.run(
        ["git", "-C", str(ROOT), "rev-parse", "--verify", "--quiet", "origin/main"],
        capture_output=True,
    )
    if origin.returncode == 0:
        if subprocess.run(
            ["git", "-C", str(ROOT), "merge-base", "--is-ancestor", "HEAD", "origin/main"]
        ).returncode != 0:
            problems.append("当前提交尚未进入 origin/main，不能发布")
    else:
        problems.append("无法找到 origin/main 引用，请先获取远程，确认祖先关系后再发布")
    if problems:
        raise SystemExit("\n".join(problems))
    print(f"标签 {tag} 与版本 {version}、变更日志一致")


def main():
    args = sys.argv[1:]
    if len(args) != 2 or args[0] not in ("bump", "verify"):
        raise SystemExit(__doc__)
    (bump if args[0] == "bump" else verify)(args[1])


if __name__ == "__main__":
    main()
