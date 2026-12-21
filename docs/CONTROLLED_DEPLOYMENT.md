# Controlled deployment

Run from a reviewed checkout with Git and Python 3.11+. Planning is the default. The repository includes a local simulator, a static file installer and an operator interface. **There is no configured production connection.** A private host adapter still needs implementation and verification against the target environment. The controller never publishes images or authorizes provider traffic.

## Routine local workflow

In PowerShell, set `$proof` to the last sanitized deployment verification record, `$oldUI` to its verified frontend tar, and `$prepared` and `$state` to separate new directories outside Git. Keep the preparation and simulation evidence private. Use one state directory per simulation.

```powershell
$source = @('--target', (git rev-parse HEAD), '--baseline', $proof)
python -B tools/deploy.py @source
```

Use `--frontend-baseline` and `--backend-baseline` instead of `--baseline` for a split deployment. See [release preparation](RELEASE_PREPARATION.md) for evidence fields. Stop on `NO_DEPLOY` (success, no adapter, network or baseline write) or `INFRASTRUCTURE_REVIEW` (exit 2, see `changes.review`).

For a deployable change, choose **one** preparation command.

```powershell
# Frontend only
python -B tools/release.py prepare @source --output $prepared

# Backend or full stack, using the reviewed local verification kit
python -B tools/release.py prepare @source --output $prepared --kit $kit --inputs $inputs
```

Preparation may need Docker and public build inputs. Simulation consumes completed artifacts. It does not run the kit. Stop on any failed preparation or outstanding review. Historical builds, expired scanner evidence and accounting code changes flagged by preparation cannot be approved through this CLI.

```powershell
python -B tools/deploy.py simulate @source --prepared $prepared --previous-frontend $oldUI --state $state
python -B tools/deploy.py verify --state $state
# Only when recovery is needed
python -B tools/deploy.py recover --state $state
```

The controller recomputes the Git plan and checks the exact source, tree, baselines, review fields, archive and inventory. Backend checks also reconcile the OCI index, platform manifest, configuration, committed context, five pinned input hashes, runtime and security evidence and synthetic rebind result. Preserve `operation.json` and the backup. Never edit the record to retry a transition.

| Route | Behavior |
| --- | --- |
| Frontend | Keep the bind-mounted directory, backend instance and sessions. Back up the verified files, stage immutable assets and atomically replace HTML last. Verify every served hash and MIME type, including the entry point. Keep old hashed files. On failure restore and verify the previous frontend. |
| Backend | Stage the previously published image by digest before maintenance. Drain, stop one writer, verify natural lock release, rebind only the image and start one replacement. Check continuity, health and the existing UI before reopening and verify again after opening. In-memory sessions are lost. |
| Full stack | Stage both artifacts before the same maintenance window. Verify the candidate UI and server together. |

The simulator uses a disposable directory, synthetic counters, an already activated grant and a mock image readback. Its `VERIFIED` result applies only to the simulation. A real adapter must check the running system independently. Never advance a deployment baseline from a simulation or from a local build.

## Future operator commands

First publish and independently verify any server image through the operator's existing private process. Keep registry authorization separate. Use one fixed adapter directory per destination, outside the checkout. Treat the adapter as trusted executable code. Pin the destination and existing identity controls in that file. Resolve credentials privately on the host.

```powershell
$bundle = @('--prepared', $prepared, '--operator', $adapter)
python -B tools/deploy.py plan @source @bundle
# Only after the operator approves this exact plan, including downtime and recovery
python -B tools/deploy.py execute @source @bundle --approve $approvedId
python -B tools/deploy.py verify --operator $adapter --approve $approvedId
# Only if required for the recorded operation
python -B tools/deploy.py recover --operator $adapter --approve $approvedId
```

Use the reviewed plan's full `id` as `$approvedId`. It binds the target, baselines, prepared summary, static archive, candidate identities and adapter bytes. Planning reads the adapter without loading it. Execution requires both flags and a fresh claim in `deployments/<id>` beside that adapter. A local lock serializes operations there. A digest confirms the chosen inputs. Access to the private adapter and its credentials controls who can operate the destination.

### Interrupted operations

If the response was lost after reopening traffic, inspect the recorded phase. For `OPENING` or `VERIFIED`, **run read-only `verify` first** with the same state. If it passes, record the result separately. Do not repeat execution or run recovery. Verification checks the serving instance, frontend and accounting continuity without rewriting the phase. A caught failure during reopening triggers an attempt to reclose traffic under the existing lease.

Use `recover` only when recovery is needed and the destination still belongs to this operation. Backend recovery **closes traffic** or confirms existing maintenance and returns `MAINTENANCE` (exit 2) for a compatible fix forward. A stale instance or missing launch evidence requires operator reconciliation. Never restore an old image, roll back the ledger, remove an ownership lock or mint a grant.

`ABORTED` means no switch was requested. Frontend recovery checks the trusted backup and the previous release's immutable assets, including shared files. It leaves candidate-only chunks untouched even if their contents changed. Unsafe paths, unexpected mutable content and conflicting immutable files needed by the previous UI block restoration. `RESTORED` confirms the previous served HTML, asset hashes and MIME types. For `UNKNOWN`, stop and reconcile host state before proceeding. Only a separate verified host record should advance the affected component's baseline.

## Private adapter contract

The adapter is a Python file whose first line is `# moving-deploy-adapter-v1`. Its `connect(action, intent, state)` returns a context manager yielding the following host interface. See `tools/deploy_sim.py` for the interface shape and the synthetic operator test in `tools/test_deploy.py`. Never import or replay a historical deployment program.

- On entry verify the pinned account, host and application, capacity and private configuration. For mutations hold a destination-wide exclusive lease, reject stale or duplicate operations across machines and bind the lease to `state.name`. Recheck ownership immediately before each mutation. Verification must be read-only. Do not suppress exceptions or expose sensitive values.
- `inspect()` returns the observed frontend source SHA, backend identity matching the candidate or baseline, opaque `mount` and `instance` IDs and booleans `maintenance`, `healthy` and `compatible`. Independently confirm the maintenance response, runtime restrictions, accounting reader compatibility and API compatibility with existing tabs. `fetch(name)` returns status, content type and bytes. Map `index.html` to `/`. Use private probes behind maintenance and verified public responses after reopening.
- Before replacement, recovery requires the original instance. A stopped backend reports the last running identity, `instance=None`, failed health, confirmed maintenance and an idle, ownerless shutdown receipt. If the candidate started before its instance was recorded locally, `inspect()` must supply a durable host-side `startReceipt` captured at launch under the destination lease. Bind `operation` to the approved ID, `instance` to the new instance ID, `image` to the OCI index and `stopped` to the shutdown history hash. Never reconstruct this evidence from the recovery request or current image.
- `stage_static(archive)`, `switch()` and `restore()` use the single-writer helpers in `deploy_static.py` on the actual mounted directory. Recheck the transferred archive, stage all bytes privately and keep the backup outside the served tree. `stage_image()` returns the independently observed `source`, `ociIndex`, `manifest` and `configuration` after pull and validation.
- `close_traffic()` is idempotent, waits for quiescence and works even if the backend is unhealthy. `stop()`, `rebind(index, stoppedHistory)`, `start()` and `open_traffic()` must enforce the host's existing guards. Change only the stopped binding after comparing the durable receipt. Never activate the original grant again.
- `account(anchor)` returns the opaque owner list, bound image, validity and idle flags, the last journal row's `event` and optional `reason`, and SHA-256 commitments. Require exactly one `closed` event with reason `shutdown` and natural owner release, followed after rebind by one `opened` event with the expected image and no reason. Terminal closures cannot authorize a rebind. `policy` covers storage, header, original expiry, credential expiry, limits and the existing grant including its original prefix hash. `totals` covers cumulative attempts, reservations and outcomes. `history` covers exact journal bytes and `prefix` excludes only the final event. With a supplied anchor, `preserved` must independently attest its exact prefix and valid monotonic replay of any subsequent events. No raw accounting records leave the host.

## Offline tests

```powershell
npm run build
python -B -m unittest discover -s tools -p "test_deploy*.py" -v
```

The journal integration uses the built server with a temporary synthetic permit and journal. It skips when the server build is absent. CI builds first.

CI runs the synthetic tests alongside the release suite. The optional Caddy integration needs the pinned local Compose image. Run `MSSA_TEST_CADDY=1 python3 -B tools/test_deploy_caddy.py -v` in a POSIX shell with Docker. The disposable container uses loopback inside an isolated network namespace, no host ports and no pulls. It exercises static serving, fallback detection and restoration only.
