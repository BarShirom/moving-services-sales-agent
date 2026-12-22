"""Plan, simulate or explicitly execute one reviewed release. See docs/CONTROLLED_DEPLOYMENT.md."""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import time
from contextlib import contextmanager, nullcontext
from pathlib import Path

sys.dont_write_bytecode = True

from deploy_inputs import validate_prepared
from deploy_static import verify_served
from release import git, plan, rev, unique
from release_prepare import external


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def save(path, data):
    """Durable intent precedes each cutover. Never overwrite the preparation evidence."""
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
        temp.write(json.dumps(data, indent=2).encode())
        temp.flush()
        os.fsync(temp.fileno())
    os.replace(temp.name, path)
    if os.name != "nt":
        fd = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)


@contextmanager
def locked(state):
    # Released by the OS on process exit. Independent of the application's ledger lock.
    with (state / "controller.lock").open("a+b") as stream:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def before(intent):
    return {key: {k: v for k, v in record.items() if k != "verifiedUtc"}
            for key, record in intent["baselines"].items()}


def check_site(host, expected, closed, mount=None, instance=None):
    observed = host.inspect()
    require(observed["maintenance"] is closed and observed["healthy"] is True
            and observed["compatible"] is True, "unexpected traffic, health or compatibility")
    require(observed["backend"] == expected["backend"]
            and observed["frontend"] == expected["frontend"]["source"], "stale baseline or wrong image")
    require(observed["mount"] and observed["instance"]
            and mount in (None, observed["mount"]) and instance in (None, observed["instance"]),
            "static mount or backend instance changed")
    verify_served(expected["frontend"]["assets"], host.fetch)
    return observed


def account(host, image, owner, *, previous=None, event=None, anchor=None):
    """Compare opaque commitments. Only the host may see accounting data."""
    proof = host.account(anchor)
    images = image if isinstance(image, tuple) else (image,)
    require(proof["owners"] == ([owner] if owner else []) and proof["image"] in images
            and proof["valid"] is True and (anchor or proof["idle"] is True),
            "accounting ownership, binding or quiescence failed")
    require(all(re.fullmatch("[a-f0-9]{64}", proof[k]) for k in ("history", "policy", "totals")),
            "incomplete accounting proof")
    if event:
        reason = "shutdown" if event == "closed" else None
        require(proof["event"] == event and proof.get("reason") == reason,
                "unexpected accounting event or closure reason")
    if previous:
        require(proof["prefix"] == previous["history"]
                and proof["history"] != previous["history"] and proof["policy"] == previous["policy"]
                and proof["totals"] == previous["totals"], "accounting continuity failed")
    if anchor:
        require(proof["preserved"] is True and proof["policy"] == anchor["policy"]
                and (proof["history"] != anchor["history"] or proof["totals"] == anchor["totals"]),
                "accounting history or grant changed")
    return proof


class Deployment:
    def __init__(self, host, state, record):
        self.host, self.state, self.record = host, state, record
        self.intent = record["intent"]
        self.old = before(self.intent)
        self.new = self.intent["candidate"]
        self.ui_only = self.intent["route"] == "FRONTEND_ONLY"

    def mark(self, phase, **fields):
        self.record.update(phase=phase, **fields)
        save(self.state / "operation.json", self.record)

    def verify(self):
        r = self.record
        if r["phase"] == "RESTORED":
            check_site(self.host, self.old, False, r["mount"], r["original"])
            return
        require(r["phase"] in ("VERIFIED", "OPENING"), "incomplete deployment, use recover")
        check_site(self.host, self.new, False, r["mount"], r["active"])
        if not self.ui_only:
            account(self.host, self.new["backend"]["ociIndex"], r["active"], anchor=r["anchor"])

    def check_recovery_target(self, current):
        """Reconcile an interrupted cutover under the destination lease, before any write."""
        r = self.record
        old, new = self.old["backend"], self.new["backend"]
        backend, instance = current["backend"], current["instance"]
        stale = "stale backend recovery"
        require(current["mount"] == r["mount"] and current["frontend"] in (
                self.old["frontend"]["source"], self.new["frontend"]["source"])
                and backend in (old, new), stale)
        if "active" in r:
            require(instance and backend == new and instance == r["active"], stale)
        elif instance is None:
            # Stop can complete before STOPPED is persisted, or after a rebind.
            require(current["maintenance"] is True and current["healthy"] is False and backend == old, stale)
            bindings = (old["ociIndex"], new["ociIndex"]) if "stopped" in r else old["ociIndex"]
            proof = account(self.host, bindings, None, event="closed")
            require("stopped" not in r or proof["history"] == r["stopped"], stale)
        elif backend == old:
            require(instance and instance == r["original"] and "stopped" not in r
                    and current["frontend"] == self.old["frontend"]["source"], stale)
        else:
            # Start succeeded but the controller never recorded the new instance.
            # Only a receipt captured at launch can associate it with this operation.
            require(instance and instance != r["original"] and r.get("stopped"), stale)
            expected = dict(operation=r["id"], instance=instance, image=new["ociIndex"], stopped=r["stopped"])
            require(current.get("startReceipt") == expected, stale)
            opened = account(self.host, new["ociIndex"], instance, event="opened")
            require(opened["prefix"] == r["stopped"], stale)

    def recover(self, *, in_session=False):
        host, r = self.host, self.record
        if r["phase"] in ("STAGING", "ABORTED"):
            self.mark("ABORTED")
            return
        if r["phase"] == "RESTORED":
            self.verify()
            return
        # A timed-out switch or reopen might already have happened.
        if not self.ui_only:
            current = host.inspect()
            # After attempting to reopen, explicitly drain again under the same lease.
            needs_close = current["maintenance"] is not True or (in_session and "active" in r)
            if not in_session or needs_close:
                self.check_recovery_target(current)
            if not needs_close:
                self.mark("MAINTENANCE")
                return
        try:
            if self.ui_only:
                current = host.inspect()
                require(current["backend"] == self.old["backend"] and current["instance"] == r["original"]
                        and current["frontend"] in (self.old["frontend"]["source"], self.new["frontend"]["source"])
                        and current["mount"] == r["mount"] and current["maintenance"] is False,
                        "frontend recovery target changed")
                host.restore()
                check_site(host, self.old, False, r["mount"], r["original"])
                self.mark("RESTORED")
            else:
                host.close_traffic()
                require(host.inspect()["maintenance"] is True, "maintenance not confirmed")
                self.mark("MAINTENANCE")
        except BaseException:
            self.mark("UNKNOWN")
            raise

    def run(self, archive):
        host = self.host
        initial = check_site(host, self.old, False)
        mount, old = initial["mount"], initial["instance"]
        if not self.ui_only:
            # Only pull/read back an independently published immutable release.
            require(self.new["backend"]["ociIndex"] != self.old["backend"]["ociIndex"]
                    and host.stage_image() == self.new["backend"], "published image identity mismatch")
        if self.intent["route"] != "BACKEND":
            # Freeze the checked bytes before maintenance, including the entry point.
            bundle = archive.read_bytes()
            require(hashlib.sha256(bundle).hexdigest() == self.intent["frontendSHA256"],
                    "frontend archive changed before staging")
            staged = self.state / "staged.tar"
            with staged.open("xb") as stream:
                stream.write(bundle)
            host.stage_static(staged)
        check_site(host, self.old, False, mount, old)
        self.mark("SWITCHING", original=old, mount=mount)
        if self.ui_only:
            host.switch()
            active = old
        else:
            host.close_traffic()
            check_site(host, self.old, True, mount, old)
            prior = self.old["backend"]["ociIndex"]
            target = self.new["backend"]["ociIndex"]
            live = account(host, prior, old)
            host.stop()
            stopped = account(host, prior, None, previous=live, event="closed")
            self.mark("STOPPED", stopped=stopped["history"])
            require(account(host, prior, None) == stopped, "stopped state changed")
            host.rebind(target, stopped["history"])
            require(account(host, target, None) == dict(stopped, image=target), "unexpected rebind mutation")
            host.start()
            if self.intent["route"] == "FULL_STACK":
                host.switch()
            active = check_site(host, self.new, True, mount)["instance"]
            require(active != old, "backend was not replaced")
            opened = account(host, target, active, previous=stopped, event="opened")
            self.record["anchor"] = {k: opened[k] for k in ("policy", "history", "totals")}
        self.mark("OPENING", active=active)
        if not self.ui_only:
            host.open_traffic()
        self.verify()
        self.mark("VERIFIED")


def session(args, operation, code, state):
    intent = operation["intent"]
    if code is None:
        from deploy_sim import Simulation
        return nullcontext(Simulation(state, intent, args.previous_frontend if args.action == "simulate" else None))
    # Only execute the exact operator-supplied bytes bound to the approved plan.
    namespace = {"__name__": "operator_adapter", "__file__": str(args.operator)}
    exec(compile(code, str(args.operator), "exec"), namespace)
    return namespace["connect"](args.action, intent, state)


def controller(args):
    start = args.action in ("simulate", "execute")
    reading = args.action in ("verify", "recover")
    if not reading:
        result = plan(rev(args.target + "^{commit}"), args.frontend_baseline or args.baseline,
                      args.backend_baseline or args.baseline)
        route = result["classification"]
        if route in ("NO_DEPLOY", "INFRASTRUCTURE_REVIEW") or (not args.prepared and not start):
            return result
        prepared = external(args.prepared)
        artifacts = validate_prepared(result, prepared)
        candidate = {side: artifacts[side] for side in ("frontend", "backend")}
        archive = (prepared if route == "FRONTEND_ONLY" else prepared / "build") / "frontend.tar"
    code = None
    if args.operator:
        require(args.action != "simulate", "simulation cannot use an operator")
        adapter = external(args.operator)
        code = adapter.read_bytes()
        require(code.partition(b"\n")[0].rstrip(b"\r") == b"# moving-deploy-adapter-v1",
                "unrecognized operator adapter")
    operator = hashlib.sha256(code).hexdigest() if code is not None else None
    if not reading:
        intent = dict(route=route, target=result["target"], tree=result["tree"], baselines=result["baselines"],
                      candidate=candidate, summarySHA256=artifacts["summarySHA256"],
                      frontendSHA256=artifacts["frontendSHA256"], operator=operator)
        operation = {"id": digest(intent), "intent": intent, "phase": "STAGING"}
        if args.action == "plan":
            return dict(result, candidate=candidate, id=operation["id"], operator=operator)
        require(args.action != "execute" or operator, "execution requires a private operator adapter")
        if operator:
            require(args.approve == operation["id"], "approval does not match deployment")
    if operator:
        require(args.state is None and re.fullmatch("[a-f0-9]{64}", args.approve or ""),
                "operator state is keyed by approval, omit --state")
        state = external(adapter.parent / "deployments" / args.approve)
        require(state == adapter.parent / "deployments" / args.approve, "unsafe operator state directory")
    else:
        state = external(args.state)
        if start:
            require(args.previous_frontend is not None, "simulation requires --previous-frontend")
    if start:
        require(not state.is_relative_to(prepared), "keep deployment state separate from prepared artifacts")
        state.parent.mkdir(parents=True, exist_ok=True)
        if not operator:
            state.mkdir()
    require(start or (state / "operation.json").is_file(), "missing deployment record")
    with locked(state.parent if operator else state):
        path = state / "operation.json"
        if reading:
            operation = json.loads(path.read_bytes(), object_pairs_hook=unique)
            require(operation["id"] == digest(operation["intent"]) and operation["intent"]["operator"] == operator,
                    "operation or operator mismatch")
            if operator:
                require(args.approve == operation["id"], "approval does not match recorded operation")
        else:
            if operator:
                state.mkdir()  # Exclusive, durable claim for this approval.
            save(path, operation)
        with session(args, operation, code, state) as host:
            deployment = Deployment(host, state, operation)
            if start:
                try:
                    deployment.run(archive)
                except (Exception, KeyboardInterrupt) as error:
                    try:
                        deployment.recover(in_session=True)
                    except Exception as recovery_error:
                        recovery_error.add_note("Recovery phase: " + operation["phase"])
                        raise
                    error.add_note("Recovery phase: " + operation["phase"])
                    raise
            elif args.action == "verify":
                deployment.verify()
            else:
                deployment.recover()
        result = dict(id=operation["id"], mode="operator" if operator else "simulation",
                      classification=operation["intent"]["route"], phase=operation["phase"])
        if args.action == "verify":
            result["verification"] = "PASSED"
            if operation["phase"] == "OPENING":
                result["guidance"] = "Serving the verified candidate. Record the result separately. Do not replay or recover."
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("action", nargs="?", choices=("plan", "simulate", "execute", "verify", "recover"),
                        default="plan")
    parser.add_argument("--target", default="HEAD")
    for flag in ("baseline", "frontend-baseline", "backend-baseline", "prepared", "state",
                 "previous-frontend", "operator"):
        parser.add_argument("--" + flag, type=Path)
    parser.add_argument("--approve", help="exact deployment id shown by plan with --operator")
    args = parser.parse_args()
    if git("rev-parse", "--show-prefix").strip():
        parser.error("run from the repository root")
    started = time.monotonic()
    result = controller(args)
    result["seconds"] = round(time.monotonic() - started, 3)
    print(json.dumps(result, indent=2))
    return 2 if result.get("reviewRequired") or result.get("phase") in ("MAINTENANCE", "UNKNOWN") else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError, KeyError, TypeError, tarfile.TarError, subprocess.CalledProcessError) as error:
        notes = " ".join(getattr(error, "__notes__", ()))
        sys.exit(f"Deployment stopped: {error} {notes}".rstrip())
