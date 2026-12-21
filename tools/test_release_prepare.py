"""Local preparation regressions. External builds and Docker calls are test doubles."""
import json
import tarfile
import unittest
from contextlib import chdir
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import release_prepare as prep
import test_release_plan as fixture


class PrepareTests(unittest.TestCase):
    def setUp(self):
        history = fixture.ReleasePlanTests()
        history.setUp()
        self.addCleanup(history.doCleanups)
        self.root = history.repo.parent
        self.enterContext(chdir(history.repo))
        self.enterContext(patch.dict("os.environ", history.env, clear=True))
        self.args = SimpleNamespace(output=self.root / "out", inputs=None, kit=None, reuse=None)
        self.history = history

    def plan(self):
        import release
        return release.plan(release.rev("HEAD"), self.history.base, self.history.base)

    def test_default_is_read_only_and_output_is_exclusive(self):
        self.history.plan("NO_DEPLOY")
        self.history.plan(None, "--output", self.args.output)
        self.assertFalse(self.args.output.exists())
        self.history.plan("NO_DEPLOY", "prepare", "--output", self.args.output)
        summary = self.args.output / "summary.json"
        original = summary.read_bytes()
        self.history.plan(None, "prepare", "--output", self.args.output)
        self.assertEqual(summary.read_bytes(), original)
        self.history.plan(None, "prepare", "--output", Path.cwd() / "private")
        self.assertFalse(Path("private").exists())

    def test_frontend_uses_committed_bytes_and_records_inventory(self):
        self.history.commit({fixture.CSS: "body {color:red}"})
        Path(fixture.CSS).write_text("dirty")
        report = self.plan()

        def run(command, *, cwd, env, **kwargs):
            self.assertNotIn("OPENAI_API_KEY", env)
            if "build" in command:
                dist = cwd / "client/dist"
                (dist / "assets").mkdir(parents=True)
                (dist / "index.html").write_text('<script src="/assets/new.js"></script>')
                (dist / "assets/new.js").write_bytes((cwd / fixture.CSS).read_bytes())

        with patch.object(prep, "sp") as runner, patch("shutil.which", return_value="npm"):
            runner.run.side_effect = run
            prep.prepare(self.args, report)
        self.assertEqual(runner.run.call_count, 3)
        self.assertFalse(report["reviewRequired"])
        self.assertEqual(report["assetDelta"], {"added": ["assets/new.js"], "removed": ["assets/main.js"],
                                                "changed": ["index.html"]})
        archive = self.args.output / "frontend.tar"
        self.assertEqual(prep.sha(archive.read_bytes()), report["frontendSHA256"])
        with tarfile.open(archive) as tar:
            self.assertEqual(tar.extractfile("assets/new.js").read(), b"body {color:red}\n")

    def test_infrastructure_stops_before_build(self):
        self.history.commit({"deploy/compose.yaml": "services: {}"})
        report = self.plan()
        prep.prepare(self.args, report)
        self.assertTrue(report["reviewRequired"])
        self.assertFalse(list(self.args.output.iterdir()))

    def snapshot(self):
        inputs = self.root / "inputs"
        pins = {}
        for name in ["APKINDEX.tar.gz", "a.apk", "b.apk", "c.apk", "d.apk"]:
            key = "server/glibc-repo/x86_64/" + name
            (inputs / key).parent.mkdir(exist_ok=True, parents=True)
            (inputs / key).write_bytes(b"fixture")
            pins[key] = prep.sha(b"fixture")
        (inputs / "build-inputs.json").write_text(json.dumps({"sources": pins}))
        self.history.commit({"server/Dockerfile": "\n".join(f"{v}  {Path(k).name}" for k, v in pins.items())})
        self.args.inputs = inputs
        return pins

    def test_tampered_input_stops_before_kit(self):
        pins = self.snapshot()
        (self.args.inputs / next(iter(pins))).write_bytes(b"unexpected")
        with self.assertRaisesRegex(ValueError, "external input hash mismatch"):
            prep.prepare(self.args, self.plan())

    def test_backend_and_full_stack_share_one_check_and_rebind(self):
        self.snapshot()
        self.args.kit = self.root / "kit"
        for route in ("BACKEND", "FULL_STACK"):
            if route == "FULL_STACK":
                self.history.commit({fixture.CSS: "body {color:red}"})
            report = self.plan()
            self.assertEqual(report["classification"], route)
            self.args.output = self.root / route
            result = dict(assets=report["baselines"]["frontend"]["assets"], frontendSHA256="b" * 64,
                          image="sha256:" + "a" * 64, reviewRequired=True, findings={"grype": ["fixture"]})
            env = {"LOCAL_GRYPE_VOLUME": "g", "LOCAL_TRIVY_VOLUME": "t"}
            with (patch.dict("os.environ", env), patch.object(prep, "local_docker", return_value={}),
                  patch.object(prep, "check_context"), patch.object(prep, "validate_build", return_value=result),
                  patch.object(prep, "sp") as runner):
                runner.run.return_value.returncode = 2
                prep.prepare(self.args, report)
            check, probe = runner.run.call_args_list
            self.assertIn(self.args.kit / "check.py", check.args[0])
            self.assertIn("--network=none", probe.args[0])
            self.assertIn(result["image"], probe.args[0])
            self.assertEqual(report["reviewReasons"], ["security findings"])

    def test_reuse_rejects_wrong_context(self):
        pins = self.snapshot()
        self.args.reuse = self.root / "build"
        self.args.reuse.mkdir()
        (self.args.reuse / "context.json").write_text(json.dumps({"files": pins}))
        with self.assertRaisesRegex(ValueError, "context differs"):
            prep.prepare(self.args, self.plan())


if __name__ == "__main__":
    unittest.main()
