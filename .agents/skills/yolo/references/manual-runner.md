# Manual read-only runner

Alpha.61 supplies this bounded manual bootstrap on the qualified Apple Silicon
macOS/local Linux ARM64 worker profile. Existing adoptions need an explicit
compatible upgrade; installation/configuration does not change a pin, grant or
level. Fresh-Mac prerequisite installation and authenticated web setup remain
#377. Native fixture qualification uses local synthetic GitHub/App services;
actual GitHub human control/App access belongs to the separate #107 pilot.

The first route installs the verified YOLO environment in an isolated worker,
checks out the reviewed client commit and performs one native GitHub GET. It
runs no client tasks, harness, models, GitHub writes or development work. Client
readiness and work readiness remain false. Pi/client/write integration is #376;
real App/model/control qualification is #107.

## Prerequisites and private configuration

The qualified host profile is Apple Silicon macOS and an explicitly selected
local Linux ARM64 Docker context. Provision its dedicated Colima VM with no
host shares and pull the [exact image](protocol.md#issue-delivery-first-execution-slice).
The command does not provision a VM, select another context or pull a fallback
image. Keep Docker/Git and the authenticated human's host gh outside the target.
Host observation rejects repository Git filter/include configuration and disables
external diff, text conversion and filesystem-monitor hooks; reconcile such a
host checkout rather than executing its client tooling on the controller.

Use the [existing operator App setup](operator-app.md)
and its private configuration/key. This route creates no App, key, control repo,
account or grant. A private operator-owned GitHub control repository/issue must
be outside the worker's single-client-repository token scope. The configured
human must retain admin/maintain access and recognition in the active adoption.
Controls are explicit human comments using GitHub's normal UI; this program
reads that session and never posts as the human.

Keep the runner configuration in an owner-only directory, as a regular0600
file. Use absolute canonical paths; controller configuration/state/operator
inputs and the worker executable must stay outside the target. The bundle may
be the complete independently verified adopted skill copy. Obtain both artifact
SHA-256 values from the selected coherent publication; the skill digest covers
`references/provenance.json`. Do not substitute latest tools or partial bundles.

```json
{
  "schema_version": 1,
  "policy": "github-bootstrap-read-v1",
  "runner_id": "my_mac",
  "context": "colima-my-yolo",
  "state_directory": "/absolute/private/yolo/state",
  "target_root": "/absolute/client",
  "operator_config": "/absolute/private/yolo/operator.json",
  "repository": "OWNER/CLIENT",
  "repository_id": 123,
  "app_id": 456,
  "installation_id": 789,
  "worker_executable": "/absolute/verified/yolo-check_linux_arm64",
  "executable_sha256": "REPLACE_WITH_VERIFIED_SHA256",
  "bundle": "/absolute/client/.agents/skills/yolo",
  "skill_sha256": "REPLACE_WITH_VERIFIED_MANIFEST_SHA256",
  "seconds": 1800,
  "approval_seconds": 300,
  "control": {
    "repository": "OWNER/PRIVATE_CONTROL",
    "repository_id": 234,
    "issue_number": 1,
    "issue_id": 345,
    "maintainer": "HUMAN_LOGIN",
    "maintainer_id": 567
  }
}
```

The numbers are illustrative; resolve stable IDs from the actual native objects.
`seconds` is1–3600 and includes bootstrap; approval wait is1–600 seconds. There
are no command, model, endpoint, token-export or credential-fallback settings.
The private state directory's parent must already exist. Preserve this binding
and state across sessions; choosing a new directory is not recovery.

## Check and bootstrap

Use the verified matching host executable, referred to below as `yolo-check`:

```sh
yolo-check runner check --config /absolute/private/yolo/runner.json
yolo-check runner bootstrap --config /absolute/private/yolo/runner.json
```

Check is local and observational: it verifies the clean host checkout, complete
adopted structure/context/bindings, protocol/publication compatibility and worker
artifact hashes. It opens no App key, GitHub session or engine and supplies no
work qualification. The manifest must identify `github-bootstrap-read-v1`; an
older adoption is refused. Use the matching executable's normal `--structure`
check and the adopted `yolo check` procedure to reconcile local findings.

Bootstrap acquires the private journal lock, reconciles known stopped workers,
then inspects the native control ledger. It emits a JSON proposal on stderr;
copy its exact `body` as a new comment in the identified control issue, using
the configured human. An emitted proposal has no authority until that unedited
native comment is observed. Approve within the displayed wait; restarting emits
a new challenge/run ID. The generated approval expires within59 minutes and
cannot be extended by posting another Run. The operator may decline by letting
the wait expire.

After approval the runner rechecks the actual local files, validates operator
metadata against the launch, then reads the signing key. The worker receives
only the narrowed one-repository read token through tmpfs. The command returns
a final structured JSON result on stdout and a nonzero exit for refusal or
unconfirmed cleanup. `completed`/exit0 describes bootstrap only. Preserve the
reported stopped worker filesystem; a fresh launch retains its old run name.

## Observe, stop, recover and resume

```sh
yolo-check runner status --config /absolute/private/yolo/runner.json
yolo-check runner stop --config /absolute/private/yolo/runner.json
yolo-check runner recover --config /absolute/private/yolo/runner.json
yolo-check runner bootstrap --config /absolute/private/yolo/runner.json --resume
```

Status observes actual engine objects and an atomic journal snapshot without
taking the controller's lifetime lock. Stop persists a fresh private Pause nonce
under its separate short-lived lock before fencing identified workers. It works
without GitHub, the checkout or key and while the controller owns the journal.
A busy controller or in-flight create returns `stopping`/unconfirmed rather than
claiming full termination from an empty inventory. A persistence failure still
permits emergency fencing, with explicit Pause-durability uncertainty.

Recover also requests local Pause, confirms actual process termination and
reconciles eligible acknowledged credential expiry with fixed-origin GitHub
server Date. Unknown mint responses, orphaned history, uncertain create/stop
and legacy/write effects stay blocked. Never edit/delete a journal, reset a
clock or post another Run to clear them. No token or key is stored in the journal.

Bootstrap with an outstanding local stop emits the exact next Pause proposal
and stops until it is published. An older Pause cannot acknowledge this stop:
its `stop_id` must match. Once acknowledged, explicit `--resume` emits a fresh
Run proposal. The local intent is cleared only after that Run is selected and
an atomic nonce comparison passes. A concurrent new stop invalidates the older
resume. Remote Pause without a local intent also requires explicit resume.

Pausing, a changed base/pin/access, unavailable control refresh or another Run
ends the selected invocation; it cannot silently rearm. No automatic intake,
maintenance timer, web endpoint, cloud exposure or L2 activation is supplied.
