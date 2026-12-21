"""Opt in with MSSA_TEST_CADDY=1 and python3 -B tools/test_deploy_caddy.py."""
import hashlib
import io
import os
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile
import time
import unittest


def fixture(label):
    js = f'console.log("{label}");\n'.encode()
    name = f"assets/main-{hashlib.sha256(js).hexdigest()[:8]}.js"
    html = f'<!doctype html><script type="module" src="/{name}"></script>'.encode()
    files = {"index.html": html, name: js}
    return files, {k: hashlib.sha256(v).hexdigest() for k, v in files.items()}, name


@unittest.skipUnless(os.environ.get("MSSA_TEST_CADDY") == "1", "requires opt-in local Caddy image")
class StaticCaddyTest(unittest.TestCase):
    def test_switch_and_recovery(self):
        from deploy_static import stage, switch, restore, verify_served
        from release_prepare import local_docker

        env = local_docker()

        def docker(*args):
            return subprocess.run(["docker", *args], check=True, capture_output=True, env=env, timeout=20)

        compose = Path(__file__).resolve().parents[1] / "deploy/compose.yaml"
        image, = re.findall(r"^\s*image: moving-services-sales-agent-caddy:[\w.-]+@(sha256:[a-f0-9]{64})$",
                            compose.read_text(encoding="utf8"), re.MULTILINE)
        self.assertEqual(docker("image", "inspect", "--format", "{{.Id}}", image).stdout.decode().strip(), image)
        tmp = Path(self.enterContext(tempfile.TemporaryDirectory()))
        root, backup, archive = tmp / "site", tmp / "backup", tmp / "new.tar"
        old, previous, old_name = fixture("old")
        new, candidate, new_name = fixture("new")
        (root / "assets").mkdir(parents=True)
        for name, data in old.items():
            (root / name).write_bytes(data)
        with tarfile.open(archive, "x:") as tar:
            for name, data in new.items():
                info = tarfile.TarInfo(name)
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))

        # Only the static handler. No external network, host ports, API, or HTTPS.
        config = tmp / "Caddyfile"
        config.write_text("{\n admin off\n auto_https off\n persist_config off\n}\n"
                          "http://:8080 {\n bind 127.0.0.1\n root * /srv\n"
                          " try_files {path} /index.html\n file_server\n}\n", encoding="utf8")
        for path in (root, root / "assets", config, root / "index.html", root / old_name):
            path.chmod(0o755 if path.is_dir() else 0o644)
        cid = docker("run", "-d", "--rm", "--pull=never", "--network=none", "--read-only",
                     "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=65532:65532",
                     "--no-healthcheck", "--log-driver=none", "--memory=128m", "--pids-limit=64",
                     "--tmpfs=/config:rw,noexec,nodev,nosuid,size=4m,uid=65532,gid=65532",
                     "--tmpfs=/data:rw,noexec,nodev,nosuid,size=4m,uid=65532,gid=65532",
                     "--mount", f"type=bind,source={root},target=/srv,readonly",
                     "--mount", f"type=bind,source={config},target=/etc/caddy/Caddyfile,readonly",
                     "--entrypoint=/usr/bin/caddy", image, "run", "--config", "/etc/caddy/Caddyfile")
        container = cid.stdout.decode().strip()
        self.assertRegex(container, r"^[a-f0-9]{64}$")
        self.addCleanup(docker, "stop", "--time=5", container)

        def fetch(path):
            url = "http://127.0.0.1:8080/" + ("" if path == "index.html" else path)
            result = docker("exec", container, "/bin/busybox", "wget", "-Y", "off", "-T", "2", "-S", "-O", "-", url)
            headers = result.stderr.decode()
            status = int(re.search(r"HTTP/1\.[01] (\d{3})", headers)[1])
            mime = re.search(r"(?im)^\s*Content-Type:\s*(.+)$", headers)[1].strip()
            return status, mime, result.stdout

        for attempt in range(10):
            try:
                fetch("index.html")
                break
            except subprocess.CalledProcessError:
                if attempt == 9:
                    raise
                time.sleep(0.2)
        verify_served(previous, fetch)
        stage(root, archive, candidate, previous, backup)
        verify_served(previous, fetch)
        started = time.perf_counter()
        switch(root, archive, candidate, previous=previous)
        switched = time.perf_counter() - started
        verify_served(candidate, fetch)
        self.assertEqual(fetch(old_name)[2], old[old_name])

        missing = "assets/missing-00000000.js"
        status, mime, body = fetch(missing)
        self.assertEqual((status, body), (200, new["index.html"]))
        self.assertTrue(mime.startswith("text/html"))
        # Use the actual fallback hash to prove MIME checking catches a false 200.
        with self.assertRaisesRegex(ValueError, "MIME"):
            verify_served({missing: candidate["index.html"]} | candidate, fetch)
        started = time.perf_counter()
        restore(root, backup, previous, candidate=candidate)
        restored = time.perf_counter() - started
        verify_served(previous, fetch)
        self.assertEqual(fetch(new_name)[2], new[new_name])
        print(f"Local Caddy switch {switched * 1000:.1f} ms, restore {restored * 1000:.1f} ms (file operations)")

        # A second cutover fails verification after its candidate-only chunk changes.
        recovery = tmp / "second-backup"
        stage(root, archive, candidate, previous, recovery)
        switch(root, archive, candidate, previous=previous)
        verify_served(candidate, fetch)
        corrupt = b"// corrupt candidate chunk\n"
        (root / new_name).write_bytes(corrupt)
        with self.assertRaisesRegex(ValueError, "Served content differs"):
            verify_served(candidate, fetch)
        restore(root, recovery, previous, candidate=candidate)
        verify_served(previous, fetch)
        self.assertEqual((root / new_name).read_bytes(), corrupt)
        self.assertEqual(fetch(new_name)[2], corrupt)


if __name__ == "__main__":
    unittest.main()
