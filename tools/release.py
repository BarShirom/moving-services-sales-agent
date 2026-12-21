"""Plan from historical verification records. Only explicit prepare can build."""
import argparse
import io
import json
import posixpath
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.dont_write_bytecode = True
HASH = r"[a-f0-9]{64}"
FRONT, BACK, BOTH, REVIEW = 1, 2, 3, 4


def git(*args, data=None):
    return subprocess.check_output(
        ["git", "--no-optional-locks", "--no-replace-objects", *args], input=data
    )


def rev(ref):
    return git("rev-parse", "--verify", "--end-of-options", ref).decode().strip()


def unique(pairs):
    if len(pairs) != len(dict(pairs)):
        raise ValueError("duplicate JSON field")
    return dict(pairs)


def evidence(path, component, target):
    if not path:
        raise ValueError(f"missing {component} baseline")
    doc = json.loads(path.read_bytes(), object_pairs_hook=unique)
    source, date = doc["source"], doc["verifiedUtc"]
    stamp = datetime.fromisoformat(date)
    if (doc["result"] != "VERIFIED" or stamp.tzinfo is None or stamp > datetime.now(timezone.utc)
            or not re.fullmatch(r"[a-f0-9]{40}", source) or rev(source + "^{commit}") != source):
        raise ValueError("expected a dated, verified deployment commit")
    if (doc.get("site", "https://sales.barshirom.com").rstrip("/") != "https://sales.barshirom.com"
            or doc.get("securityChecksPassed", True) is not True or doc.get("restoredOldImage", False) is not False
            or doc.get("health", "healthy") != "healthy"):
        raise ValueError("unexpected deployment site or failed verification")
    if "tree" in doc and doc["tree"] != rev(source + "^{tree}"):
        raise ValueError("baseline tree differs from Git")
    if git("merge-base", source, target).decode().strip() != source:
        raise ValueError("baseline is not an ancestor of target")
    result = {"source": source, "verifiedUtc": date}
    if component == "frontend":
        assets = doc["assets"]
        if ("index.html" not in assets or not any(p.endswith(".js") for p in assets)
                or not all(re.fullmatch(r"(?:assets/)?[\w.-]+", p) and p not in (".", "..")
                           and re.fullmatch(HASH, h) for p, h in assets.items())):
            raise ValueError("invalid frontend inventory")
        result["assets"] = assets
    else:
        ids = {k: doc[k] for k in ("ociIndex", "manifest", "configuration")}
        if len(set(ids.values())) != 3 or not all(re.fullmatch("sha256:" + HASH, v) for v in ids.values()):
            raise ValueError("invalid OCI identities")
        result.update(ids)
    return result


def blobs(commit, roots, include):
    """Use committed bytes without checkout filters, untracked files or local edits."""
    entries = git("ls-tree", "-rz", commit, "--", *roots).split(b"\0")
    selected = {}
    for item in filter(None, entries):
        metadata, path = item.decode().split("\t", 1)
        if include(path):
            mode, kind, oid = metadata.split()
            if kind != "blob" or mode not in ("100644", "100755"):
                raise ValueError(f"not a regular file: {path}")
            selected[path] = oid
    stream = io.BytesIO(git("cat-file", "--batch", data="".join(v + "\n" for v in selected.values()).encode()))
    for path, oid in selected.items():
        actual, kind, size = stream.readline().split()
        body = stream.read(int(size))
        if actual.decode() != oid or kind != b"blob" or stream.read(1) != b"\n":
            raise ValueError("invalid Git object stream")
        yield path, body


# Follow relative imports, re-exports and type edges on both sides of the diff.
# Unresolved project imports cannot prove that the two components are separable.
IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)['"]([^'"]+)['"]""")
WIRE = re.compile(r"\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|demoRequest|ownerRequest|"
                  r"ownerAction|OwnerAction|ownerPricing|useDemoSession|onAccept|onSubmit|onReset|axios)\b|/api/")
CODE = (".ts", ".tsx", ".js", ".jsx", ".mjs")


def boundaries(commit):
    sources = dict(blobs(commit, ["client/src", "server/src"], lambda p: p.endswith(CODE)))
    for path, source in sources.items():
        if path.startswith("server/") and any("client" in spec.split("/") for spec in IMPORT.findall(source.decode())):
            raise ValueError(f"review reverse dependency in {path}")
    pending = [p for p in sources if p.startswith("client/")]
    reached, calls = set(), set()
    while pending:
        path = pending.pop()
        if path in reached:
            continue
        reached.add(path)
        text = sources[path].decode()
        if path.startswith("client/") and WIRE.search(text):
            calls.add(path)
        if re.search(r"\bimport\s*\(\s*[^'\"\s]|\bimport\.meta\.glob", text):
            raise ValueError(f"dynamic dependency needs review in {path}")
        for spec in IMPORT.findall(text):
            if not spec.startswith("."):
                if spec not in ("react", "react-dom/client", "zod") and not spec.startswith(("react/", "node:")):
                    raise ValueError(f"review new client import in {path}")
                continue
            if spec.endswith((".css", ".svg")):
                continue
            base = posixpath.normpath(posixpath.join(posixpath.dirname(path), spec))
            stem = base.removesuffix(".js")
            matches = {name for name in [base, *(stem + ext for ext in CODE),
                                        *(stem + "/index" + ext for ext in CODE)] if name in sources}
            if len(matches) != 1:
                raise ValueError(f"review unresolved import in {path}")
            pending.extend(matches)
    return reached, calls


def impact(path, reached, calls):
    if path in calls or path in ("client/src/api.ts", "client/src/useDemoSession.ts"):
        return BOTH
    if path.startswith("server/") and path in reached:
        return BOTH
    if path in ("package.json", "package-lock.json", "server/package.json", "client/package.json"):
        return BOTH
    if path.startswith(("client/src/", "client/public/")) or path == "client/index.html":
        return FRONT
    if path in ("client/tsconfig.json", "client/vite.config.ts"):
        return BOTH
    if path in ("server/Dockerfile", "server/Dockerfile.dockerignore", "server/tsconfig.json"):
        return BACK
    if path.startswith(("server/src/api/", "server/src/contracts/")) or path in (
                "server/src/app.ts", "server/src/server.ts", "server/src/demo/router.ts",
                "server/src/demo/ownerWorkflow.ts", "server/src/demo/sessions.ts"):
        return BOTH
    if path.endswith(".md") and "/" not in path:
        return 0
    if path.startswith(("server/src/evals/", "server/tests/", "client/tests/", "data/evals/", "docs/")) or path in (
            ".github/workflows/ci.yml", ".github/workflows/ci.yaml", ".gitignore", "server/tsconfig.test.json",
            "tools/release.py", "tools/release_prepare.py", "tools/release_evidence.py",
            "tools/release_assets.py", "tools/test_release_assets.py",
            "tools/deploy.py", "tools/deploy_inputs.py", "tools/deploy_sim.py", "tools/deploy_static.py",
            "tools/test_deploy.py", "tools/test_deploy_static.py", "tools/test_deploy_caddy.py",
            "tools/check-rebind.mjs", "tools/test_release_plan.py", "tools/test_release_prepare.py"):
        return 0
    if path.startswith("server/src/"):
        return BACK if path.endswith(CODE) else REVIEW
    return REVIEW


def plan(target, frontend, backend):
    baselines = {k: evidence(p, k, target) for k, p in (("frontend", frontend), ("backend", backend))}
    if baselines["frontend"]["source"] != baselines["backend"]["source"]:
        # A split deployment must still describe a single line of development.
        a, b = (v["source"] for v in baselines.values())
        if git("merge-base", a, b).decode().strip() not in (a, b):
            raise ValueError("divergent component baselines")
    groups = {"frontend": [], "backend": [], "review": [], "ignored": []}
    changes = {}
    for side, bit in (("frontend", FRONT), ("backend", BACK)):
        base = baselines[side]["source"]
        # A move is a deletion plus an addition, including across component boundaries.
        paths = git("diff", "--no-ext-diff", "--no-renames", "--name-only", "-z", base, target, "--")
        for name in filter(None, paths.decode().split("\0")):
            changes[name] = changes.get(name, 0) | bit
    reached, calls = set(), set()
    if any(p.startswith(("client/src/", "server/src/")) and p.endswith(CODE) for p in changes):
        for source in sorted({target, *(b["source"] for b in baselines.values())}):
            try:
                dependencies, requests = boundaries(source)
                reached.update(dependencies)
                calls.update(requests)
            except ValueError as err:
                groups["review"].append(str(err))
    for path, mask in sorted(changes.items()):
        effect = impact(path, reached, calls)
        if effect == REVIEW:
            groups["review"].append(path)
        elif not effect:
            groups["ignored"].append(path)
        else:
            for side, bit in (("frontend", FRONT), ("backend", BACK)):
                if effect & bit & mask:
                    groups[side].append(path)
    label = ("NO_DEPLOY", "FRONTEND_ONLY", "BACKEND", "FULL_STACK")[
        bool(groups["frontend"]) + 2 * bool(groups["backend"])]
    return {"classification": "INFRASTRUCTURE_REVIEW" if groups["review"] else label,
            "reviewRequired": bool(groups["review"]),
            "target": target, "tree": rev(target + "^{tree}"), "baselines": baselines, "changes": groups}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", nargs="?", choices=["plan", "prepare"], default="plan")
    parser.add_argument("--target", default="HEAD")
    for flag in ("baseline", "frontend-baseline", "backend-baseline", "output", "inputs"):
        parser.add_argument("--" + flag, type=Path)
    kit = parser.add_mutually_exclusive_group()
    kit.add_argument("--kit", type=Path, help="trusted external local check.py directory")
    kit.add_argument("--reuse", type=Path, help="existing exact local build directory")
    args = parser.parse_args()
    start = time.monotonic()
    if git("rev-parse", "--show-prefix").strip():
        parser.error("run from the Git repository root")
    if args.mode == "plan" and any((args.output, args.inputs, args.kit, args.reuse)):
        parser.error("build options require explicit prepare")
    report = plan(rev(args.target + "^{commit}"), args.frontend_baseline or args.baseline,
                  args.backend_baseline or args.baseline)
    if args.mode == "prepare":
        from release_prepare import prepare
        prepare(args, report)
    report["seconds"] = round(time.monotonic() - start, 3)
    text = json.dumps(report, indent=2)
    if args.output:
        with (args.output / "summary.json").open("x", encoding="utf8") as f:
            f.write(text + "\n")
    print(text)
    return 2 if args.mode == "prepare" and report["reviewRequired"] else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.CalledProcessError) as error:
        sys.exit(f"Release stopped: {error}")
