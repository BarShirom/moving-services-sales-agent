"""Local artifact preparation for reviewed Git commits. No publishing or host operations."""
import hashlib
import io
import json
import os
import re
import shutil
import subprocess as sp
import sys
import tarfile
import tempfile
from pathlib import Path

from release import blobs, git, rev, unique
from release_evidence import frontend_inventory, validate_build


def sha(data):
    return hashlib.sha256(data).hexdigest()


def environment():
    # No inherited provider, VITE_*, cloud or npm tokens. Only local OS/tool settings.
    keep = {"PATH", "PATHEXT", "SYSTEMROOT", "COMSPEC", "WINDIR", "TEMP", "TMP", "TMPDIR",
            "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "APPDATA", "HOME",
            "PROGRAMFILES", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS"}
    return {k: v for k, v in os.environ.items() if k.upper() in keep}


def external(path):
    if path is None:
        raise ValueError("missing external directory")
    path = path.resolve()
    for item in git("worktree", "list", "--porcelain", "-z").split(b"\0"):
        if item.startswith(b"worktree ") and path.is_relative_to(Path(item[9:].decode()).resolve()):
            raise ValueError("keep artifacts, toolkits and vendor inputs outside all worktrees")
    return path


def frontend(target, backend, out):
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if not npm:
        raise ValueError("npm not found")
    with tempfile.TemporaryDirectory(dir=out) as tmp:
        root = Path(tmp)
        # Compile and test the new UI against the last verified server, not local edits.
        selections = [
            (target, ["package.json", "package-lock.json", "client/package.json", "client/src",
                      "client/tests", "client/public", "client/tsconfig.json", "client/index.html",
                      "client/vite.config.ts", "server/tests/offlineGuard.mjs"]),
            (backend, ["server/src", "server/package.json", "server/tsconfig.json"]),
        ]
        for source, paths in selections:
            for name, data in blobs(source, paths, lambda _: True):
                dest = root / name
                if (not dest.resolve().is_relative_to(root) or re.search(r"[:\\\x00-\x1f]|\.(key|pem|log)$", name)
                        or any(p.startswith(".") or p in ("node_modules", "dist") for p in dest.relative_to(root).parts)):
                    raise ValueError("unexpected build path")
                dest.parent.mkdir(exist_ok=True, parents=True)
                with dest.open("xb") as stream:
                    stream.write(data)
        env = environment()
        env.update(CI="true", npm_config_userconfig=str(root / "user.npmrc"),
                   npm_config_globalconfig=str(root / "global.npmrc"), npm_config_update_notifier="false")
        with (out / "frontend.log").open("xb") as log:
            for args in (["ci", "--ignore-scripts", "--no-audit", "--no-fund"],
                         ["test", "--workspace", "client"], ["run", "build", "--workspace", "client"]):
                sp.run([npm, *args], check=True, env=env, cwd=root, stdout=log, stderr=sp.STDOUT)
        dist = root / "client/dist"
        epoch = int(git("show", "-s", "--format=%ct", target))
        assets = {}
        with tarfile.open(out / "frontend.tar", "x:", format=tarfile.PAX_FORMAT) as tar:
            for file in sorted(dist.rglob("*"), key=lambda f: f.as_posix()):
                if file.is_symlink() or not file.resolve().is_relative_to(dist):
                    raise ValueError("unexpected link in frontend")
                if file.is_dir():
                    continue
                name = file.relative_to(dist).as_posix()
                data = file.read_bytes()
                if not 0 < len(data) <= 2_097_152:
                    raise ValueError("asset exceeds static host limits")
                item = tarfile.TarInfo(name)
                item.size, item.mode, item.mtime = len(data), 0o644, epoch
                tar.addfile(item, io.BytesIO(data))
                assets[name] = sha(data)
        if frontend_inventory(out / "frontend.tar") != assets:
            raise ValueError("Packaged assets differ from the frontend build")
        return {"assets": assets, "frontendSHA256": sha((out / "frontend.tar").read_bytes())}


def snapshot_pins(target):
    folder = "server/glibc-repo/x86_64/"
    dockerfile = git("show", target + ":server/Dockerfile").decode()
    pins = re.findall(r"^([0-9a-f]{64})  (APKINDEX\.tar\.gz|[\w.-]+\.apk)\r?$", dockerfile, re.M)
    expected = {folder + name: digest for digest, name in pins}
    if len(pins) != 5 or len(expected) != 5 or folder + "APKINDEX.tar.gz" not in expected:
        raise ValueError("expected the five authenticated external Dockerfile pins")
    return expected


def snapshot(target, inputs):
    expected = snapshot_pins(target)
    listed = json.loads((inputs / "build-inputs.json").read_bytes(), object_pairs_hook=unique)["sources"]
    if expected != listed:
        raise ValueError("expected the five authenticated external Dockerfile pins")
    for name, digest in expected.items():
        file = inputs / name
        if not file.resolve().is_relative_to(inputs) or sha(file.read_bytes()) != digest:
            raise ValueError("external input hash mismatch")
    return expected


def local_docker(*, build=False):
    env = environment()
    context = sp.check_output(["docker", "context", "show"], env=env, text=True).strip()
    endpoint = sp.check_output(["docker", "context", "inspect", context, "--format",
                                "{{.Endpoints.docker.Host}}"], env=env, text=True)
    if not re.fullmatch(r"npipe:////\./pipe/[\w.-]+|unix:///[^/].*", endpoint.strip()):
        raise ValueError("a local Docker engine is required")
    env.update(DOCKER_CONTEXT=context, BUILDX_BUILDER=context)
    if build:
        info = sp.check_output(["docker", "buildx", "inspect", context], env=env, text=True)
        if (re.findall(r"^Driver:\s+(\S+)", info, re.M) != ["docker"]
                or re.findall(r"^Endpoint:\s+(\S+)", info, re.M) != [context]):
            raise ValueError("use the selected local context's built-in Docker builder")
    return env


def check_context(build, target, pins):
    """Bind the kit's restricted context to the committed bytes, including on reuse."""
    paths = ["package.json", "package-lock.json", "client/package.json", "server/package.json",
             "server/Dockerfile", "server/Dockerfile.dockerignore", "server/tsconfig.json", "server/tsconfig.test.json",
             "client/tsconfig.json", "client/vite.config.ts", "client/index.html", "client/public",
             "client/src", "client/tests", "server/src", "server/tests", "data/evals"]
    expected = {name: sha(body) for name, body in blobs(target, paths, lambda _: True)}
    context = json.loads((build / "context.json").read_bytes(), object_pairs_hook=unique)
    if context["files"] != expected | pins:
        raise ValueError("build context differs from committed files")


def backend(args, plan, out):
    target = plan["target"]
    inputs = external(args.inputs)
    pins = snapshot(target, inputs)
    if not (args.reuse or args.kit):
        raise ValueError("specify --kit for a new check or --reuse for an exact existing build")
    status = None
    if args.reuse:
        build = external(args.reuse)
    else:
        kit = external(args.kit)
        if rev("HEAD") != target or git("status", "--porcelain"):
            raise ValueError("fresh checks require a clean worktree at the exact target")
        env = local_docker(build=True)
        for name in ("LOCAL_GRYPE_VOLUME", "LOCAL_TRIVY_VOLUME"):
            if not re.fullmatch(r"[\w.-]+", os.environ.get(name, "")):
                raise ValueError(f"specify a current local scanner database via {name}")
            env[name] = os.environ[name]
        build = out / "build"
        with (out / "check.log").open("xb") as log:
            status = sp.run([sys.executable, "-I", "-B", kit / "check.py", Path.cwd(), build,
                             "--inputs", inputs], env=env, cwd=out, stdout=log, stderr=sp.STDOUT).returncode
        if status not in (0, 2):
            raise ValueError("local kit failed, inspect check.log")
    check_context(build, target, pins)
    result = validate_build(build, target, plan["tree"], pins)
    if status is not None and status != (2 if result["reviewRequired"] else 0):
        raise ValueError("kit exit status does not match build evidence")
    # Replay only synthetic data inside the candidate by immutable ID. Never mount host state.
    probe = Path(__file__).with_name("check-rebind.mjs").read_bytes()
    with (out / "rebind.log").open("xb") as log:
        sp.run(["docker", "run", "--rm", "-i", "--pull=never", "--network=none", "--read-only",
                "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=16m", "--cap-drop=ALL",
                "--security-opt=no-new-privileges", "--entrypoint=node", result["image"],
                "--input-type=module", "-", "/app/server/dist"], input=probe, env=local_docker(),
               check=True, stdout=log, stderr=sp.STDOUT)
    previous = plan["baselines"]["backend"]["source"]
    changed = git("diff", "--name-only", previous, target, "--", "server/src/safety/aiWindow.ts",
                  "server/src/integrations/openai/validationMetadata.ts")
    result.update(reused=bool(args.reuse), syntheticRebind="PASS", accountingCodeChanged=bool(changed))
    return result


def prepare(args, report):
    route = report["classification"]
    out = external(args.output)
    if any(p and out.is_relative_to(p.resolve()) for p in (args.inputs, args.kit, args.reuse)):
        raise ValueError("use a fresh output directory separate from inputs and evidence")
    out.mkdir(parents=True, exist_ok=False)
    report.update(scope="LOCAL_ONLY", reviewRequired=route == "INFRASTRUCTURE_REVIEW")
    if route in ("NO_DEPLOY", "INFRASTRUCTURE_REVIEW"):
        return
    bases = report["baselines"]
    if route == "FRONTEND_ONLY":
        result = frontend(report["target"], bases["backend"]["source"], out)
    else:
        result = backend(args, report, out)
    old, new = bases["frontend"]["assets"], result["assets"]
    delta = {"added": sorted(new.keys() - old.keys()), "removed": sorted(old.keys() - new.keys()),
             "changed": sorted(k for k in old.keys() & new.keys() if old[k] != new[k])}
    reasons = []
    if result.get("reviewRequired"):
        reasons.append("security findings")
    if result.get("reused"):
        reasons.append("historical scans, freshness not verified")
    if result.get("trivyUpdateDue"):
        reasons.append("Trivy database update due or unknown")
    if result.get("accountingCodeChanged"):
        reasons.append("accounting compatibility")
    if route == "BACKEND" and old != new:
        reasons.append("unexpected frontend drift")
    if any(p.startswith("assets/") for p in delta["changed"]):
        reasons.append("hashed asset collision")
    if any(not re.fullmatch(r"index\.html|favicon\.svg|assets/[\w.-]+\.(js|css)", p) for p in new):
        reasons.append("new static hosting layout")
    report.update(result, assetDelta=delta, reviewReasons=reasons)
    report["reviewRequired"] = bool(reasons)
    manifest = {k: report[k] for k in ("target", "tree", "frontendSHA256", "assets", "assetDelta")}
    (out / "frontend.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf8")
