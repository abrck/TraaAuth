#!/usr/bin/env python3
"""Repository mechanical invariants checker (docs links, architecture boundaries, build manifests)."""
import fnmatch
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".git", "node_modules", "out", "release", "generated", ".rocks"}
errors: list[str] = []


def walk_files(base: Path, suffix: str):
    if not base.exists():
        return
    for p in sorted(base.rglob(f"*{suffix}")):
        if any(part in SKIP_DIRS for part in p.parts):
            continue
        yield p


def github_slug(heading: str) -> str:
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", heading)
    s = s.replace("`", "").strip().lower()
    return "".join(ch if (ch.isalnum() or ch in "-_") else ("-" if ch == " " else "") for ch in s)


def check_markdown_links() -> None:
    md_files = list(walk_files(ROOT, ".md"))
    anchors: dict[Path, set[str]] = {}
    for path in md_files:
        seen: dict[str, int] = {}
        file_anchors: set[str] = set()
        in_code = False
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith("```"):
                in_code = not in_code
                continue
            if not in_code:
                m = re.match(r"^#{1,6}\s+(.*)$", line)
                if m:
                    base = github_slug(m.group(1))
                    n = seen.get(base, 0)
                    seen[base] = n + 1
                    file_anchors.add(base if n == 0 else f"{base}-{n}")
        anchors[path] = file_anchors

    link_re = re.compile(r"\[[^\]]*\]\(([^)]+)\)")
    href_re = re.compile(r'href="([^"]+)"')
    for path in md_files:
        rel = path.relative_to(ROOT).as_posix()
        body = re.sub(r"```.*?```", "", path.read_text(encoding="utf-8"), flags=re.S)
        for target in link_re.findall(body) + href_re.findall(body):
            target = target.strip()
            if not target or target.startswith(("http://", "https://", "mailto:")):
                continue
            file_part, anchor = target.split("#", 1) if "#" in target else (target, None)
            resolved = (path.parent / file_part).resolve() if file_part else path.resolve()
            if not resolved.exists():
                errors.append(f"[docs-link] {rel}: broken relative link '{target}'")
                continue
            if anchor and resolved.suffix == ".md":
                target_anchors = anchors.get(resolved, set())
                if anchor not in target_anchors:
                    errors.append(f"[docs-link] {rel}: missing anchor '#{anchor}' in {resolved.relative_to(ROOT).as_posix()}")


def check_client_boundaries() -> None:
    renderer = ROOT / "client/src/renderer/src"
    for path in list(walk_files(renderer, ".ts")) + list(walk_files(renderer, ".tsx")):
        rel = path.relative_to(ROOT).as_posix()
        text = path.read_text(encoding="utf-8")
        if "/host/" not in rel and "window.traaHost" in text:
            errors.append(f"[host-boundary] {rel}: access HostAdapter via getHost(), not window.traaHost")
        if not rel.endswith(".test.ts") and "useAppStore()" in text:
            errors.append(f"[store-selector] {rel}: pass a selector or useShallow to useAppStore(...)")

    sandbox_exports = ROOT / "client/src/sandbox/uiExports.ts"
    if sandbox_exports.exists() and "@/components/ui/sheet" in sandbox_exports.read_text(encoding="utf-8"):
        errors.append("[ui-boundary] client/src/sandbox/uiExports.ts: remove Sheet exports (use Dialog)")

    for path in list(walk_files(ROOT / "server/templates/ui", ".ts")) + list(walk_files(ROOT / "server/templates/ui", ".tsx")):
        rel = path.relative_to(ROOT).as_posix()
        if re.search(r"\bSheet(?:Content|Header|Title|Trigger)?\b", path.read_text(encoding="utf-8")):
            errors.append(f"[ui-boundary] {rel}: use centered Dialog or inline expansion instead of Sheet")


def check_build_manifests() -> None:
    client_dir = ROOT / "client"
    required = sorted(
        [p.name for p in client_dir.glob("vite*.ts")]
        + [p.name for p in client_dir.glob("tsconfig*.json")]
        + ["electron.vite.config.ts"]
    )
    dockerignore = (ROOT / ".dockerignore").read_text(encoding="utf-8")
    docker_patterns = [
        line.strip()[len("!client/"):]
        for line in dockerignore.splitlines()
        if line.strip().startswith("!client/")
    ]
    for name in required:
        if not any(fnmatch.fnmatch(name, pat) for pat in docker_patterns):
            errors.append(f"[build-manifest] .dockerignore: missing !client/{name}")
    for mpath in (ROOT / "server/install.sh", ROOT / "server/deploy/backup.sh"):
        text = mpath.read_text(encoding="utf-8")
        rel = mpath.relative_to(ROOT).as_posix()
        for name in required:
            if name not in text:
                errors.append(f"[build-manifest] {rel}: missing client/{name}")
    if "!server/src/**" not in dockerignore:
        errors.append("[build-manifest] .dockerignore: must include '!server/src/**'")
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    if re.search(r"^\s+build:\s*$", compose, flags=re.M):
        errors.append("[build-manifest] docker-compose.yml: must pull prebuilt image (keep build: in docker-compose.build.yml)")


def main() -> None:
    check_markdown_links()
    check_client_boundaries()
    check_build_manifests()
    if errors:
        print("\n".join(errors), file=sys.stderr)
        raise SystemExit(1)
    print("check_repo: all mechanical invariants passed.")


if __name__ == "__main__":
    main()
