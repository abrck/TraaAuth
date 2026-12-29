"""由 server/tests/live.sh deployment 在一次性目录验证安装器生成的服务目录。"""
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


def login_page(port):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        conn.request("GET", "/api/login")
        response = conn.getresponse()
        assert response.status == 200
        login = json.load(response)["data"]
        assert set(login) == {"brand", "needs_setup"}
        return login
    finally:
        conn.close()


_session_tokens = {}


def session_token(endpoint):
    if endpoint not in _session_tokens:
        conn = http.client.HTTPConnection("127.0.0.1", endpoint, timeout=5)
        try:
            payload = json.dumps({
                "username": os.environ["TRAAUTH_ADMIN_USER"],
                "password": os.environ["TRAAUTH_ADMIN_PASS"],
            })
            conn.request("POST", "/api/auth/login", payload, {"Content-Type": "application/json"})
            res = conn.getresponse()
            assert res.status == 200, ("login", res.status)
            _session_tokens[endpoint] = json.load(res)["data"]["token"]
        finally:
            conn.close()
    return _session_tokens[endpoint]


def manage(endpoint, op, *, workspace=None, **args):
    connection = http.client.HTTPConnection("127.0.0.1", endpoint, timeout=10)
    headers = {"Content-Type": "application/json", "Authorization": "Bearer " + session_token(endpoint)}
    if workspace:
        headers["X-Traaauth-Software"] = workspace
    elif "id" in args:
        headers["X-Traaauth-Software"] = args["id"]
    try:
        connection.request("POST", "/api/manage", json.dumps(dict(op=op, **args)), headers)
        response = connection.getresponse()
        assert response.status == 200, (op, response.status)
        body = json.load(response)
        assert body["protocol"] == "traaauth/2"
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


def check_https(server):
    command = ["bash", "deploy/https.sh", "--preview"]
    env = dict(os.environ, TRAAUTH_PORT="19080", TRAAUTH_PUBLIC_PORT="19081")
    management = subprocess.check_output([*command, "--manage-ip", "192.0.2.10"], cwd=server, env=env, text=True)
    assert "listen 18080 ssl default_server;" in management
    assert "server 127.0.0.1:19080;" in management and "server_name 192.0.2.10;" in management
    assert "/api/login" in management and "/api/manage" in management and "/api/realtime" not in management
    public = subprocess.check_output([*command, "api.example.test"], cwd=server, env=env, text=True)
    assert "server 127.0.0.1:19081;" in public and "/api/realtime" in public
    assert "/api/login" not in public and "/api/manage" not in public
    invalid = subprocess.run([*command, "--manage-ip", "192.0.2.256"], cwd=server, capture_output=True)
    assert invalid.returncode and not invalid.stdout


def main():
    source = Path(os.environ["TRAAUTH_TEST_SERVER"]).resolve()
    uid = os.getuid() or 60001
    gid = os.getgid() or 60001
    with tempfile.TemporaryDirectory(dir=Path.cwd()) as tmp:
        root = Path(tmp)
        assert not any((source / name).exists() for name in ("data", "resources"))
        shutil.copytree(source.parent, root, dirs_exist_ok=True)
        server = root / "server"
        host = root / "client"
        assert (server / "image.tar").stat().st_size > 0
        check_https(server)
        assert not list(server.rglob("*.py"))
        assert (root / "sdk/lua/login.lua").is_file()
        for name in ("package.json", "package-lock.json", "components.json", "vite.sandbox.config.ts",
                     "vite.web.config.ts", "src/main/index.ts", "assets/traaauth.ico",
                     "licenses/Lucide.txt", "licenses/Apache-2.0.txt"):
            assert (host / name).read_bytes() == (Path("client") / name).read_bytes()
        for name in ("node_modules", "out", "dist", "release", "target"):
            assert not (host / name).exists()
        assert (server / "src/core/management.lua").is_file()
        if not os.getuid():
            for directory in (server / "src", host, server / "templates"):
                for item in [directory, *directory.rglob("*")]:
                    os.chown(item, uid, gid)
        for name in ("workbench", "workbench/ui"):
            folder = server / name
            if not os.getuid():
                os.chown(folder, uid, gid)
        for name in ("data", "resources"):
            folder = server / name
            folder.mkdir()
            if not os.getuid():
                os.chown(folder, uid, gid)
        image = (server / "image.id").read_text().strip()
        assert image == docker("image", "inspect", "--format", "{{.Id}}", os.environ["TRAAUTH_TEST_IMAGE"])
        name = "traaauth-verify-" + secrets.token_hex(8)
        env = {k: v for k, v in os.environ.items() if not k.startswith("TRAAUTH_")}
        env.update(
            TRAAUTH_ADMIN_USER=os.environ["TRAAUTH_ADMIN_USER"],
            TRAAUTH_ADMIN_PASS=os.environ["TRAAUTH_ADMIN_PASS"],
            TRAAUTH_CONTAINER=name,
            TRAAUTH_USER=f"{uid}:{gid}",
            TRAAUTH_PORT="0",
            TRAAUTH_PUBLIC_PORT="0",
        )
        with running(server, env) as (endpoint, public):
            mounts = {m["Destination"]: m["RW"] for m in json.loads(docker("inspect", "--format", "{{json .Mounts}}", name))}
            assert not any(d.startswith("/project") for d in mounts)
            assert not any(mounts["/work/templates/" + part] for part in ("ui", "backend", "config"))
            assert mounts["/work/workbench"] and mounts["/work/resources"]
            assert not manage(endpoint, "list")["apps"]
            schema = manage(endpoint, "database_schema")
            fields = next(item["fields"] for item in schema if item["name"] == "applications")
            assert [field["name"] for field in fields] == ["id", "name", "enabled", "revision", "settings"]
            login = login_page(endpoint)
            assert login == {"brand": "TraaAuth", "needs_setup": False}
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
        (root / "service.env").touch()
        for excluded in ("node_modules", "out", "release", "dist"):
            (host / excluded).mkdir()
        backup = root / "backup.tar.gz"
        subprocess.run(["sh", "deploy/backup.sh", "create", backup], cwd=server, env=env, check=True)
        restored = root / "restore"
        subprocess.run(["sh", "deploy/backup.sh", "restore", backup, restored], cwd=server, env=env, check=True)
        refused = subprocess.run(["sh", "deploy/backup.sh", "restore", backup, restored],
                                 cwd=server, env=env, capture_output=True)
        assert refused.returncode and "已存在" in refused.stderr.decode()
        for item in (".dockerignore", "LICENSE", "client/package.json", "client/package-lock.json",
                     "client/components.json", "client/vite.sandbox.config.ts", "client/vite.web.config.ts",
                     "client/src/main/index.ts", "client/licenses/Lucide.txt", "sdk/lua/traaauth.lua",
                     "sdk/c/include/traaauth.h"):
            assert (restored / item).read_bytes() == (root / item).read_bytes()
        assert not (restored / "service.env").exists()
        for excluded in ("node_modules", "out", "release", "dist"):
            assert not (restored / "client" / excluded).exists()
        print("恢复后的客户端工程和构建输入一致，未带入凭据、偏好或构建目录。", flush=True)
        for folder in (server, restored / "server"):
            with running(folder, env) as (endpoint, public):
                assert login_page(endpoint) == login
                assert manage(endpoint, "list")["apps"][0]["id"] == scope["id"]
                assert manage(endpoint, "signing_key")["public_key"] == pin
                items = manage(endpoint, "invoke", **scope, action="licenses", input={})["items"]
                assert len(items) == 1 and items[0]["key"] == card["key"]
                print("原目录重启" if folder == server else "独立目录恢复",
                      "软件 ID、签名公钥和唯一一张卡密一致，复用了本地镜像。", flush=True)


if __name__ == "__main__":
    main()
