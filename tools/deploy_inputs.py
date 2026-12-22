"""Validate local preparation evidence against a separately computed release plan."""
import json
import re
import tarfile
from pathlib import Path

from release import unique
from release_evidence import frontend_inventory, validate_build
from release_prepare import check_context, sha, snapshot_pins


def validate_prepared(plan: dict, directory: Path) -> dict:
    """Read existing artifacts only. No build, Docker, or deployment actions."""
    route, target, bases = plan["classification"], plan["target"], plan["baselines"]
    if route not in ("FRONTEND_ONLY", "BACKEND", "FULL_STACK") or plan["reviewRequired"] is not False:
        raise ValueError("Plan is not eligible for deployment")
    if directory.is_symlink() or any(p.is_symlink() for p in directory.iterdir()):
        raise ValueError("Unexpected link in prepared output")
    raw = (directory / "summary.json").read_bytes()
    report = json.loads(raw, object_pairs_hook=unique)
    if (not isinstance(report, dict) or report.get("scope") != "LOCAL_ONLY" or report.get("reviewRequired") is not False
            or report.get("reviewReasons") != [] or any(report.get(k) != v for k, v in plan.items())):
        raise ValueError("Prepared summary needs review or differs from the release plan")

    backend = {k: v for k, v in bases["backend"].items() if k != "verifiedUtc"}
    if route == "FRONTEND_ONLY":
        archive = directory / "frontend.tar"
        try:
            result = dict(assets=frontend_inventory(archive), frontendSHA256=sha(archive.read_bytes()))
        except (tarfile.TarError, EOFError) as exc:
            raise ValueError("Invalid prepared frontend archive") from exc
    else:
        guarded = {"server/src/safety/aiWindow.ts", "server/src/integrations/openai/validationMetadata.ts"}
        if (report.get("reused") is not False or report.get("accountingCodeChanged") is not False
                or guarded.intersection(plan["changes"]["backend"])
                or report.get("syntheticRebind") != "PASS"
                or (directory / "rebind.log").read_bytes().strip() != b"Synthetic image rebind passed."):
            raise ValueError("Fresh build and verified accounting compatibility required")
        build = directory / "build"
        if any(p.is_symlink() for p in build.iterdir()):
            raise ValueError("Unexpected link in build evidence")
        pins = snapshot_pins(target)
        check_context(build, target, pins)
        result = validate_build(build, target, plan["tree"], pins)
        if result.get("reviewRequired") is not False or result.get("trivyUpdateDue") is not False:
            raise ValueError("Build evidence requires security review")
        backend = dict(source=target, ociIndex=result["image"], manifest=result["manifest"],
                       configuration=result["config"])
        result = dict(result, reused=False, accountingCodeChanged=False, syntheticRebind="PASS")

    old, new = bases["frontend"]["assets"], result["assets"]
    delta = dict(added=sorted(new.keys() - old.keys()), removed=sorted(old.keys() - new.keys()),
                 changed=sorted(k for k in old.keys() & new.keys() if old[k] != new[k]))
    if ((route == "BACKEND" and old != new) or any(k.startswith("assets/") for k in delta["changed"])
            or any(not re.fullmatch(r"index\.html|favicon\.svg|assets/[\w.-]+\.(js|css)", k) for k in new)):
        raise ValueError("Unexpected frontend drift, hashed asset collision or layout")
    expected = dict(plan, scope="LOCAL_ONLY", reviewReasons=[], assetDelta=delta, **result)
    report.pop("seconds", None)
    manifest = json.loads((directory / "frontend.json").read_bytes(), object_pairs_hook=unique)
    if report != expected or manifest != {k: expected[k] for k in (
            "target", "tree", "frontendSHA256", "assets", "assetDelta")}:
        raise ValueError("Prepared evidence differs from verified artifacts")
    frontend = dict(source=bases["frontend"]["source"] if route == "BACKEND" else target, assets=new)
    return dict(frontend=frontend, backend=backend, summarySHA256=sha(raw), frontendSHA256=result["frontendSHA256"])
