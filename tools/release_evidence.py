"""Read-only consistency checks for a trusted local check.py run. Never grants approval."""

import hashlib
import json
import re
import tarfile
from datetime import datetime, timezone
from pathlib import Path

from release_assets import validate_index


AUDITS = ("npm-audit.json", "npm-audit-production.json")
HASHED = {"candidate-oci.tar", "frontend.tar", "context.tar", "spdx.json", "provenance.json",
          "trivy.json", "grype.json", "runtime-proof.json", "test-summary.json", "tls-icu.json",
          "caddy.log", *AUDITS}


def _require(ok, reason):
    if not ok:
        raise ValueError(reason)


def _archive_files(path, *, frontend=False):
    files = {}
    index = None
    with tarfile.open(path, "r:") as tar:
        for member in tar:
            name = member.name
            _require(member.isfile() and name not in files and not re.search(r"[:\\\x00-\x1f]", name)
                     and not {"", ".", ".."}.intersection(name.split("/")), "Unsafe archive member")
            if frontend:
                _require(0 < member.size <= 2_097_152, "Invalid static asset size")
            with tar.extractfile(member) as stream:
                if frontend and name == "index.html":
                    index = stream.read()
                    files[name] = hashlib.sha256(index).hexdigest()
                else:
                    files[name] = hashlib.file_digest(stream, "sha256").hexdigest()
    if frontend:
        validate_index(index, files)
    return files


def frontend_inventory(path):
    return _archive_files(path, frontend=True)


def validate_build(build: Path, commit: str, tree: str, snapshot: dict[str, str]) -> dict:
    """Check identity, artifacts and raw findings before reporting any local results."""
    def read(name):
        return json.loads((build / name).read_bytes())

    def digest(name):
        with (build / name).open("rb") as stream:
            return hashlib.file_digest(stream, "sha256").hexdigest()

    try:
        m, ctx = read("release-manifest.json"), read("context.json")
        ident, hashes, scans = m["identity"], m["hashes"], m["scannerResults"]
        image, platform, config = ident["localIndex"], ident["manifest"], ident["config"]
        _require(m["scope"] == "LOCAL_CHECK_ONLY" and m["registry"] is None and m["approved"] is False,
                 "Unexpected release scope")
        _require(commit == m["source"] == ident["commit"] == ctx["source"]
                 and tree == m["tree"] == ident["tree"] == ctx["sourceTree"]
                 and all(re.fullmatch("[a-f0-9]{40}", x) for x in (commit, tree)), "Source mismatch")
        _require(ident["platform"] == "linux/amd64" and len({image, platform, config}) == 3
                 and all(re.fullmatch("sha256:[a-f0-9]{64}", x) for x in (image, platform, config)),
                 "Invalid OCI identity")
        _require(hashes == {name: digest(name) for name in HASHED}
                 and hashes["candidate-oci.tar"] == ident["ociArchiveSHA256"]
                 and hashes["context.tar"] == ident["contextSHA256"]
                 and hashes["spdx.json"] == scans["spdxSHA256"]
                 and digest("linux-amd64.tar") == scans["platformArchiveSHA256"], "Artifact mismatch")
        for name, pin in (("candidate-oci.tar", image), ("linux-amd64.tar", platform)):
            with tarfile.open(build / name, "r:") as tar:
                refs = json.load(tar.extractfile("index.json"))["manifests"]
                _require([ref["digest"] for ref in refs] == [pin], "OCI archive mismatch")

        files = _archive_files(build / "context.tar")
        _require(files == ctx["files"] and len(snapshot) == 5 and snapshot == ctx["snapshot"]
                 and {k for k in files if k.startswith("server/glibc-repo/")} == set(snapshot)
                 and snapshot.items() <= files.items() and len(files) == ctx["tracked"] + 5,
                 "Build inputs mismatch")
        summary, assets = read("test-summary.json"), frontend_inventory(build / "frontend.tar")
        _require(assets == m["static"] == summary["assets"], "Static assets mismatch")
        tests, conv, price = m["tests"], m["conversation"], m["pricing"]
        _require(all(m[k] == summary[k] for k in ("tests", "conversation", "pricing", "npm"))
                 and summary["verification"] == ident["verification"] and summary["fixtureExit"] == 0
                 and summary["typecheck"] == summary["build"] == "PASS"
                 and tests["failed"] == tests["skipped"] == [0, 0]
                 and all(type(n) is int and n > 0 for n in (tests["server"], tests["client"],
                                                          conv["passed"], price["evaluated"]))
                 and conv["failed"] == price["invalid"] == 0 and price["total"] == price["evaluated"]
                 and conv["notRun"] >= 0 and conv["total"] == conv["passed"] + conv["notRun"], "Incomplete tests")

        proof, tls = read("runtime-proof.json"), read("tls-icu.json")
        limits = proof["restrictions"]
        _require(proof["image"] == image and proof["node"] == m["node"] and proof["ws"] == m["ws"]
                 and re.fullmatch(r"v\d+\.\d+\.\d+", m["node"]) and re.fullmatch(r"\d+\.\d+\.\d+", m["ws"])
                 and proof["uid"] == proof["gid"] == 65532 and proof["http"] == 200
                 and proof["healthcheck"] == "healthy" and proof["health"] == "ok"
                 and all(proof[k] is True for k in ("gracefulStop", "nnp", "seccomp", "caps"))
                 and limits["ReadonlyRootfs"] is True and limits["CapDrop"] == ["ALL"]
                 and limits["NetworkMode"] == "none" and not limits["PortBindings"]
                 and tls["result"] == "PASS" and tls["nodeSha256"] == proof["nodeBinary"] == proof["self"]
                 and b"PASS: redirect" in (build / "caddy.log").read_bytes(), "Runtime proof mismatch")

        g, t = read("grype.json"), read("trivy.json")
        target = g["source"]["target"]
        _require(config == target["imageID"] == t["Metadata"]["ImageID"] and t["Results"]
                 and t["Metadata"]["DiffIDs"] == ident["diffIDs"] == [x["digest"] for x in target["layers"]]
                 and 0 < scans["spdxPackages"] == len(read("spdx.json")["packages"]), "Scan identity mismatch")
        _require(all(isinstance(v, list) for v in (g["matches"], g.get("ignoredMatches", []),
                                                   scans["grype"], t["Results"]))
                 and all(isinstance(r.get("Vulnerabilities", []), list) for r in t["Results"]),
                 "Invalid scanner output")
        grype = [v["vulnerability"]["id"] for v in g["matches"]]
        trivy = [v["VulnerabilityID"] for r in t["Results"] for v in r.get("Vulnerabilities", [])]
        ignored = len(g.get("ignoredMatches", []))
        _require(grype == [v["id"] for v in scans["grype"]] and trivy == scans["trivy"]
                 and ignored == scans["ignored"] and all(re.fullmatch(r"[\w.:-]{1,100}", v)
                                                         for v in grype + trivy), "Scan findings mismatch")
        findings = dict(grype=[{"id": vid, "severity": row["vulnerability"]["severity"],
                                "package": row["artifact"]["name"]} for vid, row in zip(grype, g["matches"])],
                        trivy=trivy, ignored=ignored)
        _require(set(m["npm"]) == set(AUDITS), "Missing npm audit")
        for key, name in zip(("npmFull", "npmProduction"), AUDITS):
            audit = read(name)
            counts, packages = audit["metadata"]["vulnerabilities"], audit["vulnerabilities"]
            _require("error" not in audit and isinstance(packages, dict) and counts["total"] == len(packages)
                     and all(type(v) is int and v >= 0 for v in counts.values())
                     and counts["total"] == sum(counts[k] for k in ("info", "low", "moderate", "high", "critical"))
                     and m["npm"][name] == dict(counts=counts, packages=sorted(packages)), "Invalid npm audit")
            findings[key] = sorted(packages)
        review = any(findings.values())
        _require(m["reviewRequired"] is review, "Inconsistent review flag")
        grype_db = read("grype-db.json")
        trivy_db = (build / "trivy-db.txt").read_text(encoding="utf8")
        _require(grype_db["valid"] is True and grype_db["built"] == m["grypeDatabase"]
                 and trivy_db == m["trivyDatabase"], "Scanner database metadata mismatch")
        # Grype reports validity itself. Offline Trivy also reports its next scheduled update.
        match = re.search(r"NextUpdate:\s*(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)(?:\.\d+)? \+0000 UTC", trivy_db)
        current = bool(match and datetime.fromisoformat(match[1] + "+00:00") > datetime.now(timezone.utc))
        return dict(assets=assets, image=image, manifest=platform, config=config, node=m["node"], ws=m["ws"],
                    tests={k: tests[k] for k in ("server", "client")}, frontendSHA256=hashes["frontend.tar"],
                    checkedAt=m["recordedUTC"], grypeDatabase=m["grypeDatabase"],
                    trivyNextUpdateUTC=match[1] if match else None, trivyUpdateDue=not current,
                    reviewRequired=review, findings=findings)
    except (KeyError, TypeError, AttributeError, IndexError, tarfile.TarError, EOFError) as exc:
        raise ValueError("Malformed build evidence") from exc
