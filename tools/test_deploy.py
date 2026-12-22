"""Temporary Git histories, synthetic receipts and a disposable host. No external services."""
import io
import json
import subprocess
import tarfile
import unittest
from contextlib import chdir
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import deploy
import release_prepare
import test_release_plan as git_fixture
from deploy_sim import Simulation
from test_deploy_static import files, hashes

PROJECT = Path(__file__).resolve().parents[1]


def archive(path, data):
    with tarfile.open(path, "x:") as tar:
        for name, raw in data.items():
            item = tarfile.TarInfo(name)
            item.size = len(raw)
            tar.addfile(item, io.BytesIO(raw))
    return dict(assets=hashes(data), frontendSHA256=release_prepare.sha(path.read_bytes()))


class ControllerTests(unittest.TestCase):
    def setUp(self):
        self.git = git_fixture.ReleasePlanTests()
        self.git.setUp()
        self.addCleanup(self.git.doCleanups)
        self.enterContext(chdir(self.git.repo))
        self.enterContext(patch.dict("os.environ", self.git.env, clear=True))
        self.root = self.git.repo.parent
        self.state = self.root / "state"
        self.output = self.root / "prepared"
        old = self.root / "old.tar"
        self.baseline = self.git.evidence("live", assets=archive(old, files("old"))["assets"])
        self.args = SimpleNamespace(target="HEAD", baseline=self.baseline, frontend_baseline=None,
                                    backend_baseline=None, prepared=self.output, state=self.state,
                                    previous_frontend=old, operator=None, approve=None)

    def prepare(self, route):
        changes = {}
        if route != "BACKEND":
            changes[git_fixture.CSS] = "body { color: red }"
        if route != "FRONTEND_ONLY":
            changes[git_fixture.LOGIC] = "export const n = 2;"
        self.git.commit(changes)
        report = deploy.plan(deploy.rev("HEAD"), self.baseline, self.baseline)
        self.assertEqual(report["classification"], route)
        data = files("old" if route == "BACKEND" else "new")

        def ui(target, previous, out):
            return archive(out / "frontend.tar", data)

        def backend(args, plan, out):
            build = out / "build"
            build.mkdir()
            (out / "rebind.log").write_text("Synthetic image rebind passed.\n")
            result = dict(archive(build / "frontend.tar", data), image="sha256:" + "b" * 64,
                          manifest="sha256:" + "2" * 64, config="sha256:" + "3" * 64,
                          reviewRequired=False, trivyUpdateDue=False)
            for name in ("snapshot_pins", "check_context"):
                self.enterContext(patch("deploy_inputs." + name))
            self.build_check = self.enterContext(patch("deploy_inputs.validate_build", return_value=result))
            return dict(result, reused=False, syntheticRebind="PASS", accountingCodeChanged=False)

        with patch.object(release_prepare, "frontend", ui), patch.object(release_prepare, "backend", backend):
            release_prepare.prepare(SimpleNamespace(output=self.output, kit=None, inputs=None, reuse=None), report)
        self.summary = self.output / "summary.json"
        self.summary.write_text(json.dumps(report))

    def call(self, action="simulate"):
        self.args.action = action
        return deploy.controller(self.args)

    def read(self, name="synthetic"):
        return json.loads((self.state / (name + ".json")).read_bytes())

    def test_no_deploy_and_infrastructure_never_contact_host(self):
        with patch("deploy.session") as host, patch("deploy.validate_prepared") as prepared:
            self.assertEqual(self.call("execute")["classification"], "NO_DEPLOY")
            self.git.commit({"deploy/Caddyfile": "# changed"})
            review = self.call()
            self.assertEqual(review["classification"], "INFRASTRUCTURE_REVIEW")
            self.assertIn("deploy/Caddyfile", review["changes"]["review"])
            self.assertFalse(self.state.exists())
            host.assert_not_called()
            prepared.assert_not_called()

    def test_frontend_only_and_duplicate_execution(self):
        self.prepare("FRONTEND_ONLY")
        with patch.object(Simulation, "account", side_effect=AssertionError("unexpected accounting read")):
            self.assertEqual(self.call()["phase"], "VERIFIED")
            self.assertEqual(self.call("verify")["phase"], "VERIFIED")
        data = self.read()
        self.assertEqual((data["instance"], data["sessions"]), ("old", ["synthetic"]))
        self.assertEqual(self.read("operation")["phase"], "VERIFIED")
        with self.assertRaises(FileExistsError):
            self.call()
        self.assertEqual(self.call("recover")["phase"], "RESTORED")
        self.assertEqual(self.call("verify")["phase"], "RESTORED")
        self.assertEqual(self.read()["events"], data["events"])

    def test_tampering_and_stale_plan_block_before_session(self):
        self.prepare("FRONTEND_ONLY")
        report = json.loads(self.summary.read_bytes())
        with patch("deploy.session") as connect:
            for change in (dict(target="f" * 40), dict(tree="0" * 40), dict(reviewRequired=True),
                           dict(reviewReasons=["unresolved"]), dict(baselines={}), dict(frontendSHA256="0" * 64)):
                self.summary.write_text(json.dumps(report | change))
                with self.subTest(change=change), self.assertRaises(ValueError):
                    self.call()
            self.summary.write_text(json.dumps(report))
            (self.output / "frontend.tar").write_bytes(b"corrupt")
            with self.assertRaises(ValueError):
                self.call()
            connect.assert_not_called()

    def test_stale_host_rejected_before_staging(self):
        self.prepare("FRONTEND_ONLY")
        with patch.object(Simulation, "inspect", return_value=dict(healthy=True, compatible=True,
                          maintenance=False, backend={})), patch.object(Simulation, "stage_static") as stage:
            with self.assertRaisesRegex(ValueError, "stale baseline"):
                self.call()
            stage.assert_not_called()
        self.assertEqual(self.read("operation")["phase"], "ABORTED")

    def test_frontend_bad_response_automatically_restores(self):
        self.prepare("FRONTEND_ONLY")
        fetch = Simulation.fetch

        def fallback(host, name):
            if name.endswith("new.js"):
                return 200, "text/html", b"SPA fallback"
            return fetch(host, name)

        with patch.object(Simulation, "fetch", fallback), self.assertRaisesRegex(ValueError, "MIME"):
            self.call()
        self.assertEqual(self.call("verify")["phase"], "RESTORED")
        self.assertEqual((self.state / "site/index.html").read_bytes(), files("old")["index.html"])

    def test_corrupt_candidate_chunk_restores_and_verifies_previous_ui(self):
        self.prepare("FRONTEND_ONLY")
        switch = Simulation.switch
        chunk = self.state / "site/assets/main-new.js"

        def corrupt(host):
            switch(host)
            chunk.write_bytes(b"broken")

        with patch.object(Simulation, "switch", corrupt), self.assertRaisesRegex(ValueError, "Served content"):
            self.call()
        self.assertEqual(self.call("verify")["phase"], "RESTORED")
        self.assertEqual(chunk.read_bytes(), b"broken")
        for name, body in files("old").items():
            self.assertEqual((self.state / "site" / name).read_bytes(), body)

    def test_backend_and_full_stack(self):
        for route in ("BACKEND", "FULL_STACK"):
            with self.subTest(route=route):
                self.args.state = self.state = self.root / route
                self.args.prepared = self.output = self.root / (route + "-build")
                self.prepare(route)
                self.assertEqual(self.call()["phase"], "VERIFIED")
                self.assertEqual(self.call("verify")["phase"], "VERIFIED")
                d = self.read()
                self.assertFalse(d["maintenance"])
                self.assertEqual(d["owners"], ["new"])
                self.assertEqual(d["binding"], "sha256:" + "b" * 64)
                self.assertEqual([e["event"] for e in d["events"]],
                                 ["allowance_activated", "opened", "attempt", "closed", "opened"])
                self.assertEqual(d["events"][-2]["reason"], "shutdown")
                self.assertEqual(d["policy"]["expiry"], "2031-01-03")
                self.assertEqual(d["policy"]["grant"], [50, 1000000, deploy.digest("original prefix")])
                self.assertEqual(d["totals"], dict(attempts=26, units=53000, micros=530000))
                tag = "old" if route == "BACKEND" else "new"
                self.assertEqual((self.state / "site/index.html").read_bytes(), files(tag)["index.html"])

    def test_image_mismatch_precedes_maintenance(self):
        self.prepare("BACKEND")
        with patch.object(Simulation, "stage_image", return_value={}), self.assertRaisesRegex(ValueError, "identity"):
            self.call()
        self.assertFalse(self.read()["maintenance"])
        self.assertEqual(self.read()["owners"], ["old"])

    def test_build_evidence_and_rebind_must_still_pass(self):
        self.prepare("BACKEND")
        with patch("deploy.session") as connect:
            self.build_check.return_value["trivyUpdateDue"] = True
            with self.assertRaisesRegex(ValueError, "security review"):
                self.call()
            self.build_check.return_value["trivyUpdateDue"] = False
            (self.output / "rebind.log").write_bytes(b"")
            with self.assertRaisesRegex(ValueError, "accounting compatibility"):
                self.call()
            connect.assert_not_called()

    def test_interrupted_frontend_recovers_from_record_only(self):
        self.prepare("FRONTEND_ONLY")
        switch = Simulation.switch

        def interrupt(host):
            switch(host)
            raise SystemExit

        with patch.object(Simulation, "switch", interrupt), self.assertRaises(SystemExit):
            self.call()
        self.assertEqual(self.read("operation")["phase"], "SWITCHING")
        self.args.prepared = self.args.previous_frontend = self.args.baseline = None
        self.assertEqual(self.call("recover")["phase"], "RESTORED")
        self.assertEqual(self.call("verify")["phase"], "RESTORED")

    def test_unhealthy_candidate_stays_in_maintenance(self):
        self.prepare("BACKEND")
        start = Simulation.start

        def unhealthy(host):
            start(host)
            host.data["healthy"] = False

        with patch.object(Simulation, "start", unhealthy), self.assertRaisesRegex(ValueError, "health"):
            self.call()
        self.assertEqual(self.read("operation")["phase"], "MAINTENANCE")
        self.assertTrue(self.read()["maintenance"])
        self.assertEqual(self.read()["instance"], "new")

    def test_changed_allowance_rejected_before_restart(self):
        self.prepare("BACKEND")
        rebind = Simulation.rebind

        def reset(host, image, history):
            rebind(host, image, history)
            host.data["policy"]["expiry"] = "2032-01-03"

        with patch.object(Simulation, "rebind", reset), self.assertRaisesRegex(ValueError, "rebind mutation"):
            self.call()
        self.assertTrue(self.read()["maintenance"])
        self.assertIsNone(self.read()["instance"])

    def test_interruption_recovers_without_replay(self):
        self.prepare("FULL_STACK")
        with patch.object(Simulation, "start", side_effect=SystemExit), self.assertRaises(SystemExit):
            self.call()
        self.assertEqual(self.read("operation")["phase"], "STOPPED")
        stopped = self.read()
        self.assertEqual(self.call("recover")["phase"], "MAINTENANCE")
        self.assertEqual(self.call("recover")["phase"], "MAINTENANCE")
        self.assertEqual(stopped, self.read())
        self.assertEqual(stopped["owners"], [])

    def interrupt_after(self, method):
        original = getattr(Simulation, method)

        def interrupt(host):
            original(host)
            raise SystemExit

        with patch.object(Simulation, method, interrupt), self.assertRaises(SystemExit):
            self.call()

    def assert_stale(self, replacement):
        record = self.read("operation")
        deploy.save(self.state / "synthetic.json", replacement)
        with patch.object(Simulation, "close_traffic") as close, self.assertRaisesRegex(ValueError, "stale backend"):
            self.call("recover")
        close.assert_not_called()
        self.assertEqual(self.read(), replacement)
        self.assertEqual(self.read("operation"), record)

    def test_switching_requires_original_instance_before_closing_traffic(self):
        self.prepare("BACKEND")
        with patch.object(Simulation, "close_traffic", side_effect=SystemExit), self.assertRaises(SystemExit):
            self.call()
        self.assertEqual(self.read("operation")["phase"], "SWITCHING")
        old = self.read()
        self.assert_stale(old | dict(instance="other", owners=["other"]))
        deploy.save(self.state / "synthetic.json", old)
        self.assertEqual(self.call("recover")["phase"], "MAINTENANCE")
        self.assertTrue(self.read()["maintenance"])

    def test_interruption_after_graceful_stop_before_record(self):
        self.prepare("BACKEND")
        self.interrupt_after("stop")
        self.assertEqual(self.read("operation")["phase"], "SWITCHING")
        with patch.object(Simulation, "close_traffic") as close:
            self.assertEqual(self.call("recover")["phase"], "MAINTENANCE")
            close.assert_not_called()

    def test_unrecorded_candidate_needs_independent_launch_receipt(self):
        self.prepare("BACKEND")
        self.interrupt_after("start")
        self.assertEqual(self.read("operation")["phase"], "STOPPED")
        new = self.read()
        self.assert_stale(new | dict(instance="other", owners=["other"]))
        self.assert_stale(new | dict(startReceipt=None))
        for key in ("operation", "instance", "image", "stopped"):
            with self.subTest(key=key):
                self.assert_stale(new | dict(startReceipt=new["startReceipt"] | {key: "other"}))
        deploy.save(self.state / "synthetic.json", new)
        self.assertEqual(self.call("recover")["phase"], "MAINTENANCE")
        self.assertEqual(self.read(), new)

    def test_lost_reopen_response_verifies_without_replaying_mutations(self):
        self.prepare("BACKEND")
        self.interrupt_after("open_traffic")
        self.assertFalse(self.read()["maintenance"])
        saved = {p: p.read_bytes() for p in self.state.glob("*.json")}
        for method in ("close_traffic", "stop", "rebind", "start", "open_traffic", "persist"):
            self.enterContext(patch.object(Simulation, method, side_effect=AssertionError(method)))
        for _ in range(2):
            result = self.call("verify")
            self.assertEqual((result["phase"], result["verification"]), ("OPENING", "PASSED"))
            self.assertIn("Do not replay", result["guidance"])
        self.assertEqual(saved, {p: p.read_bytes() for p in self.state.glob("*.json")})

    @unittest.skipUnless((PROJECT / "server/dist/safety/aiWindow.js").is_file(), "build server for journal test")
    def test_real_synthetic_journal_receipts_across_rebind(self):
        receipts = json.loads(subprocess.check_output(
            ["node", "tools/check-rebind.mjs", "server/dist", "--receipts"], cwd=PROJECT))
        self.assertIs(receipts["ownerReleased"], True)
        self.prepare("BACKEND")
        persist = Simulation.persist

        def use_journal_rows(host):
            event = host.data["events"][-1]["event"]
            if event in receipts:
                host.data["events"][-1] = receipts[event]
            persist(host)

        with patch.object(Simulation, "persist", use_journal_rows):
            self.assertEqual(self.call()["phase"], "VERIFIED")
        self.assertEqual(self.read()["events"][-2:], [receipts["closed"], receipts["opened"]])
        self.assertEqual(self.read()["binding"], receipts["opened"]["imageDigest"])

    def test_wrong_opening_image_blocks_traffic_and_unrecorded_recovery(self):
        self.prepare("BACKEND")
        start = Simulation.start

        def wrong_image(host):
            start(host)
            host.data["events"][-1]["imageDigest"] = "sha256:" + "0" * 64
            host.persist()

        with (patch.object(Simulation, "start", wrong_image), patch.object(Simulation, "open_traffic") as reopen,
              self.assertRaisesRegex(ValueError, "binding")):
            self.call()
        reopen.assert_not_called()
        self.assertTrue(self.read()["maintenance"])
        with patch.object(Simulation, "close_traffic") as close, self.assertRaisesRegex(ValueError, "binding"):
            self.call("recover")
        close.assert_not_called()

    def test_only_graceful_close_allows_rebind(self):
        self.prepare("BACKEND")
        stop = Simulation.stop

        def wrong_close(host):
            stop(host)
            host.data["events"][-1] = row
            host.persist()

        for row in [dict(event="shutdown"), dict(event="closed"),
                    *(dict(event="closed", reason=r) for r in
                      ("expired", "operator_stop", "budget_exhausted", "journal_failed", "unexpected"))]:
            self.args.state = self.state = self.root / (row.get("reason") or row["event"])
            with (self.subTest(receipt=row), patch.object(Simulation, "stop", wrong_close),
                  patch.object(Simulation, "rebind") as bind, patch.object(Simulation, "start") as start):
                with self.assertRaisesRegex(ValueError, "closure reason"):
                    self.call()
                bind.assert_not_called()
                start.assert_not_called()
                self.assertTrue(self.read()["maintenance"])

    def test_verify_detects_reset_and_stale_recovery_cannot_close_another_release(self):
        self.prepare("BACKEND")
        self.call()
        data = self.read()
        data["totals"]["attempts"] = 0
        deploy.save(self.state / "synthetic.json", data)
        with self.assertRaisesRegex(ValueError, "accounting history"):
            self.call("verify")
        data["instance"] = "someone-else"
        deploy.save(self.state / "synthetic.json", data)
        with self.assertRaisesRegex(ValueError, "stale backend"):
            self.call("recover")
        self.assertFalse(self.read()["maintenance"])

    def test_ownership_conflict_blocks_rebind(self):
        self.prepare("BACKEND")
        stop = Simulation.stop

        def still_owned(host):
            stop(host)
            host.data["owners"] = ["old"]
            host.persist()

        with (patch.object(Simulation, "stop", still_owned), patch.object(Simulation, "rebind") as bind,
              self.assertRaisesRegex(ValueError, "ownership")):
            self.call()
        bind.assert_not_called()
        self.assertEqual(self.read()["owners"], ["old"])
        self.assertTrue(self.read()["maintenance"])
        with patch.object(Simulation, "close_traffic") as close, self.assertRaisesRegex(ValueError, "ownership"):
            self.call("recover")
        close.assert_not_called()

    def test_reopen_timeout_after_success_drains_same_instance(self):
        self.prepare("BACKEND")
        reopen = Simulation.open_traffic

        def lose_response(host):
            reopen(host)
            raise TimeoutError("lost acknowledgement")

        with patch.object(Simulation, "open_traffic", lose_response), self.assertRaisesRegex(TimeoutError, "lost"):
            self.call()
        self.assertEqual(self.read("operation")["phase"], "MAINTENANCE")
        self.assertTrue(self.read()["maintenance"])
        self.assertEqual(self.read()["owners"], ["new"])
        self.assertEqual(sum(e["event"] == "closed" for e in self.read()["events"]), 1)

    def test_failed_reopen_and_unconfirmed_maintenance(self):
        self.prepare("BACKEND")
        close = Simulation.close_traffic

        def fail_reclose(host):
            if host.data["instance"] == "new":
                raise OSError("unreachable")
            close(host)

        with (patch.object(Simulation, "close_traffic", fail_reclose),
              patch.object(Simulation, "open_traffic", side_effect=OSError("lost acknowledgement")),
              self.assertRaisesRegex(OSError, "unreachable")):
            self.call()
        self.assertEqual(self.read("operation")["phase"], "UNKNOWN")
        self.assertEqual(self.call("recover")["phase"], "MAINTENANCE")

    def test_operator_requires_approval_of_exact_plan(self):
        self.prepare("FRONTEND_ONLY")
        with self.assertRaisesRegex(ValueError, "private operator"):
            self.call("execute")
        self.args.state = None
        self.args.operator = self.root / "fake_adapter.py"
        self.args.operator.write_bytes(b"""# moving-deploy-adapter-v1
from contextlib import nullcontext
from pathlib import Path
from deploy_sim import Simulation
def connect(action, intent, state):
    return nullcontext(Simulation(state, intent, Path(__file__).parent / 'old.tar'))
""")
        self.args.approve = self.call("plan")["id"]
        original = self.args.operator.read_bytes()
        self.args.operator.write_bytes(original + b"# adapter changed\n")
        with self.assertRaisesRegex(ValueError, "approval"):
            self.call("execute")
        self.assertFalse((self.root / "deployments").exists())
        self.args.operator.write_bytes(original)
        self.assertEqual(self.call("execute")["phase"], "VERIFIED")
        self.assertEqual(self.call("verify")["phase"], "VERIFIED")
        with self.assertRaises(FileExistsError):
            self.call("execute")
        self.args.state = self.root / "another"
        with self.assertRaisesRegex(ValueError, "omit --state"):
            self.call("execute")


if __name__ == "__main__":
    unittest.main()
