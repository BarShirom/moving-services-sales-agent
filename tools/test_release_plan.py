"""Exercise the planner CLI against temporary Git histories with synthetic evidence."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

CLI = Path(__file__).resolve().with_name("release.py")
CSS = "client/src/styles.css"
LOGIC = "server/src/internal.ts"


class ReleasePlanTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = Path(tmp.name) / "repo"
        self.repo.mkdir()
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        self.env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0")
        self.git("init", "-q", "-b", "main")
        self.commit({
            "client/src/main.tsx": "import { label } from '../../server/src/shared';\nconsole.log(label);",
            "server/src/shared.ts": "import { word } from './words.js';\nexport const label = word;",
            "server/src/words.ts": "export const word = 'test';",
            CSS: "body { color: blue }", LOGIC: "export const n = 1;",
        })
        self.base = self.evidence("base")

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", *args],
            cwd=self.repo, env=self.env, text=True).strip()

    def commit(self, changes):
        for name, text in changes.items():
            path = self.repo / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes((text + "\n").encode())
        self.git("add", "-A")
        self.git("commit", "-qm", "synthetic change")

    def evidence(self, name, **overrides):
        path = self.repo.parent / (name + ".json")
        data = dict(result="VERIFIED", verifiedUtc="2025-01-01T00:00:00Z", source=self.git("rev-parse", "HEAD"),
                    assets={"index.html": "a" * 64, "assets/main.js": "b" * 64},
                    ociIndex="sha256:" + "c" * 64, manifest="sha256:" + "d" * 64,
                    configuration="sha256:" + "e" * 64)
        path.write_text(json.dumps(data | overrides), encoding="utf-8")
        return path

    def plan(self, expected, *options, baseline=None):
        proc = subprocess.run([sys.executable, "-B", CLI, "--baseline", baseline or self.base,
                               "--target", "HEAD", *options], cwd=self.repo, env=self.env,
                              capture_output=True, text=True, timeout=30)
        if expected is None:
            self.assertNotEqual(proc.returncode, 0, proc.stdout)
        else:
            self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertEqual(json.loads(proc.stdout)["classification"], expected)
            self.assertEqual(json.loads(proc.stdout)["reviewRequired"], expected == "INFRASTRUCTURE_REVIEW")

    def test_paths(self):
        for name, content, expected in (
            (".github/workflows/ci.yml", "name: check", "NO_DEPLOY"),
            ("docs/guide.md", "# Guide", "NO_DEPLOY"),
            ("server/tests/sample.test.ts", "// test", "NO_DEPLOY"),
            ("client/tests/ui.test.tsx", "// test", "NO_DEPLOY"),
            (CSS, "body { color: red }", "FRONTEND_ONLY"),
            ("client/src/api.ts", "export const endpoint = 'demo';", "FULL_STACK"),
            ("client/src/request.ts", "export const load = () => fetch('/api/demo');", "FULL_STACK"),
            ("client/src/Submit.tsx", "export function submit(data) { onSubmit(data); }", "FULL_STACK"),
            ("server/src/demo/router.ts", "export const handler = () => null;", "FULL_STACK"),
            (LOGIC, "export const n = 2;", "BACKEND"),
            ("server/src/shared.ts", "import { word } from './words.js';\nexport const label = word.trim();", "FULL_STACK"),
            ("server/src/words.ts", "export const word = 'updated';", "FULL_STACK"),
            ("package-lock.json", '{"lockfileVersion": 3}', "FULL_STACK"),
            ("client/package.json", '{"name": "client"}', "FULL_STACK"),
            ("server/Dockerfile", "FROM scratch", "BACKEND"),
            ("deploy/compose.yaml", "services: {}", "INFRASTRUCTURE_REVIEW"),
            ("deploy/Caddyfile", "# proxy", "INFRASTRUCTURE_REVIEW"),
            ("unknown/build.sh", "exit 0", "INFRASTRUCTURE_REVIEW"),
            ("client/src/view.ts", "export const load = name => import(name);", "INFRASTRUCTURE_REVIEW"),
        ):
            with self.subTest(name=name):
                self.commit({name: content})
                self.plan(expected)
            self.base = self.evidence("base")

    def test_deletion_and_rename_out_of_runtime(self):
        (self.repo / CSS).unlink()
        self.commit({})
        self.plan("FRONTEND_ONLY")
        self.base = self.evidence("base")
        (self.repo / "docs").mkdir()
        (self.repo / LOGIC).rename(self.repo / "docs/example.md")
        self.commit({})
        self.plan("BACKEND")

    def test_removed_import_keeps_previous_shared_dependency(self):
        (self.repo / "server/src/shared.ts").unlink()
        self.commit({"client/src/main.tsx": "export const label = 'new';"})
        self.plan("FULL_STACK")

    def test_mixed_and_independent_baselines(self):
        self.commit({CSS: "body { color: red }"})
        frontend = self.evidence("frontend")
        self.commit({LOGIC: "export const n = 2;"})
        backend = self.evidence("backend")
        self.plan("FULL_STACK")
        self.plan("BACKEND", "--frontend-baseline", frontend)
        self.plan("FRONTEND_ONLY", "--backend-baseline", backend)
        self.plan("NO_DEPLOY", "--frontend-baseline", frontend, "--backend-baseline", backend)
        self.commit({"deploy/Caddyfile": "# proxy"})
        self.plan("INFRASTRUCTURE_REVIEW")

    def test_missing_or_inconsistent_evidence(self):
        self.plan(None, baseline=self.repo.parent / "missing.json")
        self.plan(None, "--frontend-baseline", self.evidence("bad-frontend", assets={}))
        self.plan(None, "--backend-baseline", self.evidence("bad-backend", manifest="invalid"))
        for patch in ({"result": "PENDING"}, {"verifiedUtc": "2025-01-01T00:00:00"},
                      {"verifiedUtc": "2999-01-01T00:00:00Z"}, {"source": "f" * 40},
                      {"tree": "a" * 40}, {"assets": {}}, {"securityChecksPassed": False},
                      {"site": "https://other.example.invalid"}, {"restoredOldImage": True},
                      {"manifest": "sha256:" + "c" * 64}, {"configuration": "invalid"}):
            with self.subTest(patch=patch):
                self.plan(None, baseline=self.evidence("invalid", **patch))


if __name__ == "__main__":
    unittest.main()
