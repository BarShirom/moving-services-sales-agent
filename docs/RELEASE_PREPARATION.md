# Local release preparation

Run from the repository root with Python 3.11+ and Git. Use a reviewed commit. Planning reads local Git objects and dated verification records only. It does not inspect a live site, advance a baseline or infer deployment from the tip of a branch.

## Plan

In these PowerShell examples, set `$proof` to the external, sanitized `verification.json` from a successful deployment. Use a fresh output directory outside every worktree.

```powershell
python -B tools/release.py --baseline $proof --target HEAD
python -B tools/release.py plan --frontend-baseline $uiProof --backend-baseline $serverProof --target HEAD
```

The default target is `HEAD`. A single baseline supplies both components. Either component flag can override it. Each record must have `result` equal to `VERIFIED`, a timezone-qualified ISO `verifiedUtc` in the past, and `source` equal to the full deployed commit SHA. If present, `tree` must match. Use related ancestors of the target with local history available.

- The frontend record needs `assets`, a JSON object mapping relative filenames to lowercase SHA-256 hex digests, including the HTML entry point and JavaScript.
- The backend record needs distinct `ociIndex`, `manifest` and `configuration` SHA-256 digests with the `sha256:` prefix.

Use trusted records. Format and ancestry checks cannot authenticate their origin. A local build manifest or planner summary is insufficient. After an independently verified deployment, advance only the components actually replaced. Never supply a ledger, permit, credentials or a raw host capture.

| Classification | Decision |
| --- | --- |
| `NO_DEPLOY` | Only documentation, offline checks, CI or local preparation tooling changed. |
| `FRONTEND_ONLY` | Prepare static files against the verified backend. |
| `BACKEND` | Prepare a server image. Check the generated UI against the previous inventory. |
| `FULL_STACK` | Prepare the image and static files together, once. |
| `INFRASTRUCTURE_REVIEW` | Stop before building. Review Compose, Caddy, unfamiliar paths or unresolved imports. |

The planner compares component trees independently. A rename affects both paths. It follows relative imports and type edges from client sources in old and new trees, including server modules bundled by Vite. Request handlers, API interactions and workspace dependency changes are treated conservatively. These project-specific rules are a heuristic. Review new aliases, dynamic imports, wire contracts and compatibility with open tabs when changing boundaries.

## Prepare and read the result

```powershell
$out = Join-Path $env:TEMP ("release-" + [guid]::NewGuid())
python -B tools/release.py prepare --baseline $proof --target HEAD --output $out
Get-Content -Raw "$out/summary.json" | ConvertFrom-Json
```

For a UI change, put the project Node 26 and npm on PATH. The tool copies committed frontend inputs and the verified server source to a temporary directory. It runs a clean install with dependency lifecycle scripts disabled, the client tests and the client build including TypeScript. It writes `frontend.tar`, a SHA-256 inventory in `frontend.json`, a log and the summary. Removed names describe the inventory difference. Keep previously referenced hashed assets available during rollout.

For either server route use one of the following instead, with a new `$out` per run.

```powershell
python -B tools/release.py prepare --baseline $proof --output $out --inputs $inputs --kit $kit
python -B tools/release.py prepare --baseline $proof --output $out --inputs $inputs --reuse $build
```

- `$inputs` holds the authenticated external `build-inputs.json` and five files under `server/glibc-repo/x86_64/`. Their bytes must match the manifest and Dockerfile. A changed base or snapshot requires separate vendor verification. Keep all inputs and private evidence outside Git.
- `$kit` is the reviewed local verification directory containing `check.py`, `release_check.py`, `stage_checks.py`, `verify_image.py`, `runtime_check.py` and `runtime_tls.py`. This executes trusted code. Use a clean target HEAD, local Linux Docker with Buildx and Compose, Node, OpenSSL, cached scanner images and current database volumes named by `LOCAL_GRYPE_VOLUME` and `LOCAL_TRIVY_VOLUME`. The kit can download public build inputs and run npm audits. It uses local disposable containers including Caddy and leaves the verified images and `$out/build`. Check its pinned runtime expectations and tag availability before a new build.
- `$build` is an existing complete local check directory for the exact commit and tree. Reuse reads the archives, proofs and raw scan results without rewriting them or repeating builds and scans. Historical scan freshness remains a review item.
- Both routes need the exact local image. The tool verifies the committed build context and runs the synthetic accounting rebind with networking disabled and disposable storage. No host state is mounted. A changed accounting gate or diagnostic vocabulary needs a compatibility review. Review findings, ignored matches, database freshness and unexpected static differences. Previous risk decisions never transfer.

A valid plan exits 0. Check `classification` and `reviewRequired`. Preparation returns 0 for completed local checks or no deployment, 2 for a summary requiring review, and nonzero without a completed summary on failure. Treat partial outputs as failed. No command grants deployment approval.

## Manual work

Check the current host, identities, capacity, security evidence, accounting ownership and recovery path before publication or cutover. Registry publication and readback, static promotion, any maintenance window, image binding, deployment, browser checks and authorized live verification remain separate. Historical deployment helpers contain release-specific pins and assumptions about the first allowance transition. Never replay them.

Run the local automation tests with `python -B -m unittest discover -s tools -p "test_release*.py" -v`. They use temporary Git repositories and test doubles for npm, the external kit and Docker. To exercise the synthetic rebind directly after the normal application build, run `node tools/check-rebind.mjs server/dist`.
