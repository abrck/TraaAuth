"""由 client/native/tests/live.sh deployment 在一次性目录验证安装器生成的服务目录。"""
import base64
import http.client
import json
import os
import secrets
import shutil
import subprocess
import tempfile
import uuid
from contextlib import contextmanager
from pathlib import Path


def docker(*args):
    return subprocess.check_output(["docker", *args], text=True).strip()


def port(name, internal):
    host, number = docker("port", name, f"{internal}/tcp").rsplit(":", 1)
    assert host == "127.0.0.1"
    return int(number)


def manage(endpoint, op, **args):
    connection = http.client.HTTPConnection("127.0.0.1", endpoint, timeout=10)
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + os.environ["TRAAUTH_TOKEN"]}
    if "id" in args:
        headers["X-Traaauth-Software"] = args["id"]
    try:
        connection.request("POST", "/api/manage", json.dumps(dict(op=op, **args)), headers)
        response = connection.getresponse()
        assert response.status == 200, (op, response.status)
        body = json.load(response)
        assert body["protocol"] == "traaauth/1"
        return body["data"]
    finally:
        connection.close()


@contextmanager
def running(server, env):
    name = env["TRAAUTH_CONTAINER"]
    try:
        result = subprocess.run(["sh", "start.sh", "--offline"], cwd=server,
                                env=env, text=True, capture_output=True)
        if result.returncode:
            raise RuntimeError(result.stderr)
        assert "已就绪" in result.stdout and "Loaded image" not in result.stdout
        assert docker("inspect", "--format", "{{.State.Health.Status}}", name) == "healthy"
        public = port(name, 8081)
        yield port(name, 8080), public
    finally:
        if name in docker("container", "ls", "--format", "{{.Names}}").splitlines():
            docker("stop", "-t", "8", name)


def main():
    source = Path(os.environ["TRAAUTH_TEST_SERVER"]).resolve()
    uid = os.getuid() or 60001
    gid = os.getgid() or 60001
    with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
        root = Path(tmp)
        assert not any((source / name).exists() for name in ("data", "resources", "native-template"))
        server = root / "server"
        shutil.copytree(source, server)
        assert (server / "image.tar").stat().st_size > 0
        assert (server / "deploy/https.sh").is_file()
        assert not list(server.rglob("*.py"))
        assert (server / "sdk/login.lua").is_file()
        assert not (server / "deploy/TraaAuth.sh").exists()
        for name in ("data", "resources"):
            folder = server / name
            folder.mkdir()
            if not os.getuid():
                os.chown(folder, uid, gid)
        image = (server / "image.id").read_text().strip()
        assert image == docker("image", "inspect", "--format", "{{.Id}}", os.environ["TRAAUTH_TEST_IMAGE"])
        name = "traaauth-verify-" + secrets.token_hex(8)
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRAAUTH_")}
        env.update(TRAAUTH_TOKEN=os.environ["TRAAUTH_TOKEN"], TRAAUTH_CONTAINER=name,
                   TRAAUTH_SOCKET_VOLUME=name, TRAAUTH_USER=f"{uid}:{gid}",
                   TRAAUTH_PORT="0", TRAAUTH_PUBLIC_PORT="0")
        docker("volume", "create", name)
        try:
            docker("run", "--rm", "--network", "none", "-v", f"{name}:/socket",
                   "--entrypoint", "sh", image, "-ec", f"chmod 700 /socket && chown {uid}:{gid} /socket")
            with running(server, env) as (endpoint, public):
                assert not manage(endpoint, "list")["apps"]
                software = manage(endpoint, "create", name="安装验证")
                scope = {"id": software["id"], "revision": software["revision"]}
                pin = manage(endpoint, "signing_key")["public_key"]
                card = manage(endpoint, "invoke", **scope, action="issue", input={"hours": 24})
                assert card["key"] and str(uuid.UUID(scope["id"])) == scope["id"]
                assert len(base64.b64decode(pin, validate=True)) == 32
                print("临时空库已就绪，两个端口仅绑定回环，非特权进程完成首次发卡。", flush=True)
                failed = subprocess.run(["sh", "deploy/backup.sh", "create", root / "busy.tar.gz"],
                                        cwd=server, env=env, capture_output=True)
                assert failed.returncode != 0 and not (root / "busy.tar.gz").exists()
            backup = root / "backup.tar.gz"
            subprocess.run(["sh", "deploy/backup.sh", "create", backup], cwd=server, env=env, check=True)
            restored = root / "restore"
            subprocess.run(["sh", "deploy/backup.sh", "restore", backup, restored], cwd=server, env=env, check=True)
            refused = subprocess.run(["sh", "deploy/backup.sh", "restore", backup, restored],
                                     cwd=server, env=env, capture_output=True)
            assert refused.returncode and "已存在" in refused.stderr.decode()
            for folder in (server, restored / "server"):
                with running(folder, env) as (endpoint, public):
                    assert manage(endpoint, "list")["apps"][0]["id"] == scope["id"]
                    assert manage(endpoint, "signing_key")["public_key"] == pin
                    items = manage(endpoint, "invoke", **scope, action="licenses", input={})["items"]
                    assert len(items) == 1 and items[0]["key"] == card["key"]
                    print("原目录重启" if folder == server else "独立目录恢复",
                          "软件 ID、签名公钥和唯一一张卡密一致，复用了本地镜像。", flush=True)
        finally:
            docker("volume", "rm", name)


if __name__ == "__main__":
    main()
