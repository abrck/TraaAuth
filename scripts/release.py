"""版本号与发布校验。用法：python scripts/release.py bump X.Y.Z | verify vX.Y.Z"""
from datetime import date
from pathlib import Path
import json
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
PKG = ROOT / "client/package.json"
LOCK = ROOT / "client/package-lock.json"
CHANGELOG = ROOT / "CHANGELOG.md"

SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def write_text(path: Path, text: str) -> None:
    path.write_text(text, encoding="utf-8", newline="\n")


def read_json(path: Path) -> dict:
    return json.loads(read_text(path))


def package_version() -> str:
    version = read_json(PKG).get("version")
    if not isinstance(version, str) or not SEMVER.match(version):
        raise SystemExit("client/package.json 缺少有效的 version")
    return version


def lock_version() -> str:
    data = read_json(LOCK)
    top = data.get("version")
    root_pkg = (data.get("packages") or {}).get("", {}).get("version")
    if top != root_pkg or not isinstance(top, str):
        raise SystemExit("client/package-lock.json 版本字段不一致")
    return top


def bump(version: str) -> None:
    if not SEMVER.match(version):
        raise SystemExit(f"版本必须形如 X.Y.Z：{version}")
    current = package_version()
    if version == current:
        raise SystemExit(f"版本已是 {version}")
    if tuple(map(int, version.split("."))) < tuple(map(int, current.split("."))):
        raise SystemExit(f"版本 {version} 低于当前版本 {current}，不允许降级")

    changelog = read_text(CHANGELOG)
    marker = "## [未发布]\n"
    if marker not in changelog:
        raise SystemExit("CHANGELOG.md 缺少「## [未发布]」段")
    if re.search(rf"^## \[{re.escape(version)}\]", changelog, re.MULTILINE):
        raise SystemExit(f"CHANGELOG.md 已包含 {version}")

    pkg = read_json(PKG)
    pkg["version"] = version
    write_text(PKG, json.dumps(pkg, indent=2, ensure_ascii=False) + "\n")

    lock = read_json(LOCK)
    lock["version"] = version
    if isinstance(lock.get("packages"), dict) and "" in lock["packages"]:
        lock["packages"][""]["version"] = version
    write_text(LOCK, json.dumps(lock, indent=2, ensure_ascii=False) + "\n")

    write_text(
        CHANGELOG,
        changelog.replace(
            marker, f"{marker}\n## [{version}] - {date.today().isoformat()}\n", 1
        ),
    )
    print(f"已更新版本为 {version}，请检查差异后提交并推送 v{version} 标签")


def verify(tag: str) -> None:
    if not tag.startswith("v") or not SEMVER.match(tag[1:]):
        raise SystemExit(f"标签必须形如 vX.Y.Z：{tag}")
    version = tag[1:]
    problems = []
    if package_version() != version:
        problems.append(f"client/package.json 版本为 {package_version()}，与标签 {tag} 不一致")
    if lock_version() != version:
        problems.append(f"client/package-lock.json 版本为 {lock_version()}，与标签 {tag} 不一致")
    if not re.search(
        rf"^## \[{re.escape(version)}\]", read_text(CHANGELOG), re.MULTILINE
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


def main() -> None:
    args = sys.argv[1:]
    if len(args) != 2 or args[0] not in ("bump", "verify"):
        raise SystemExit(__doc__)
    (bump if args[0] == "bump" else verify)(args[1])


if __name__ == "__main__":
    main()
