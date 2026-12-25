# Checked worker environment

Use only for explicit local-runner worker preparation/repair. This is the Linux ARM64 environment layer of [story #373](https://github.com/normzhou/yolo-dev/issues/373); App execution, Pi work/checkpoints, Mac host onboarding and L2 activation have separate gates. The [runner contract](protocol.md#issue-delivery-environment-readiness) governs behavior. The executable is `yolo-check` from the same identified YOLO publication as this complete skill.

## Supported qualification profile

The upstream Dev Containers Ubuntu 24.04 base is pinned to `mcr.microsoft.com/devcontainers/base@sha256:ec556aed93f62aa6d13fe72c5db09da4e29a7c9b87c568dbca0ee5717466926a`, native Linux ARM64. Qualify the actual image/mount/network configuration outside the worker. The tested fixture has 2 CPUs, 4 GiB memory, 512 PIDs, no-new-privileges, no SYS_ADMIN, no host mounts/engine socket/credentials and no published ports. Runtime limits must be finite and no higher than those ceilings. The in-worker check validates observable OS/resource facts and the supplied digest; that digest is trusted launcher input, **not in-worker image or isolation attestation**. Controller #106 owns effective launch enforcement.

Pins: base Git 2.43.0, mise 2026.11.0, Node 22.21.1, gh 2.103.3 and Pi 1.5.0. mise and gh downloads have publisher-pinned SHA-256; Node uses the embedded mise lock. Pi and its complete npm graph use embedded package/lock files with lifecycle scripts disabled. No model requests, GitHub authentication or client adoption are performed. OpenCode qualification remains #378.

The installer is a static Go executable and needs no preinstalled Python, Go, mise, Node or gh. Run it inside the supported worker with write access to `/opt/yolo` and `/workspace`. Host prerequisites and authenticated web setup belong to #377; these are not Mac host installation instructions.

## Install, check and repair

Obtain/checksum-verify the matching release executable and standalone skill using [the distribution guide](checker.md). The publisher build binds the exact skill manifest digest into the executable. Supply that complete extracted skill to `ensure`; the embedded baseline/locks cannot be replaced by client configuration. Preserve existing target pins; installing this worker copy does not upgrade the client's `.agents/skills/yolo` or `.yolo/adoption.json`.

Worker-capable releases also attach `yolo-skill-<version>.tar.gz` and its named entry in `SHA256SUMS`. Download both from the selected release, verify the archive checksum **before extraction**, then extract into an empty staging directory; its `yolo/` directory is the complete skill. Verify the manifest and every inventoried file as in the distribution guide. Keep the resolved tag/publication, executable and skill together throughout preparation.

```sh
# In the worker, after the trusted launcher inspected this exact image/profile:
/usr/local/bin/yolo-check worker ensure --stage yolo \
  --image mcr.microsoft.com/devcontainers/base@sha256:ec556aed93f62aa6d13fe72c5db09da4e29a7c9b87c568dbca0ee5717466926a \
  --bundle /input/yolo

# After checkout at the agreed path, use the client's own mise tasks/locks:
/usr/local/bin/yolo-check worker ensure \
  --image mcr.microsoft.com/devcontainers/base@sha256:ec556aed93f62aa6d13fe72c5db09da4e29a7c9b87c568dbca0ee5717466926a \
  --bundle /input/yolo --repo /workspace/repos/owner/repo \
  --setup setup --check check --lock uv.lock --lock scripts/setup.sh --lock scripts/health.sh

# Observe the same environment without installing or running setup:
/usr/local/bin/yolo-check worker check \
  --image mcr.microsoft.com/devcontainers/base@sha256:ec556aed93f62aa6d13fe72c5db09da4e29a7c9b87c568dbca0ee5717466926a \
  --repo /workspace/repos/owner/repo \
  --check check --lock uv.lock --lock scripts/setup.sh --lock scripts/health.sh
```

Substitute the client's actual task names/input files; the extra locks above are examples. `mise.toml` and `mise.lock` are always included. Repeat `--lock` for **all** setup/check scripts, version files and application locks that define the environment. They must be bounded regular files inside the worktree. The receipt hashes a canonical JSON inventory of relative filename -> SHA-256, plus the current client commit. Missing inputs block; symlink/path escapes fail. Never declare a secret file as a lock input. For client/combined stages, use `--require-env NAME` for a required runtime input's presence; values are not recorded or tested against live services.

Stages are `base`, `yolo`, `client`, `combined` (default). Client/combined need a Git worktree at `/workspace/repos/<owner>/<repo>` or `/workspace/worktrees/<owner>/<repo>/<task>`. `check` returns 0 only for pass, 1 for fail/blocked/unverified, and emits the contract's `yolo-readiness/v1` JSON. Diagnostic output stays on stderr. `--diagnostics` includes bounded raw subcommand failure output there: keep it private and never paste it into shared checkpoints. A per-command timeout defaults to ten minutes, with a thirty-minute maximum and process-group termination.

## Composition and readiness

The release-owned global mise config/lock live under `/opt/yolo/baseline`. Client-owned project config/locks extend them using native mise hierarchy. A client may select Node 20 for its app while Pi continues through the absolute Node 22 baseline path. Data/cache/state are under `/workspace/tools` and `/workspace/cache`; managed gh and installer inputs are under `/opt/yolo`. Skill copies are versioned by their bound manifest digest under `/opt/yolo/skill/`, preserving earlier worker releases. Do not put project/user data in managed tool/harness directories.

`ensure` materializes verified owned assets, installs locked baseline tools and Pi, validates the complete skill, then installs the client's locked tools and runs its declared setup task. It never generates or upgrades client locks. Known missing/partial Node, gh, Pi and managed-asset damage can be repaired; a missing client virtualenv is reconstructed by the client's own setup. Unknown files in a versioned skill and unmanaged nonempty prefixes are preserved for reconciliation. After client activity, recheck declared inputs and YOLO constraints, including after failure. Changed locks remain available for inspection and cannot yield pass.

`check` uses absolute baseline tools and independent constraints, validates mise's active installed client tools and runs only the health task. The pinned mise executes that **entire client-config-reading subprocess** inside a no-network/no-persistent-write sandbox; implicit hooks, task dependencies and automatic tool/dependency installation are disabled. Temporary/device writes remain allowed. Unsupported sandboxing or checks requiring persistent writes/network fail; adapt the client health task to inspect local readiness and put effects in setup or a separately authorized probe. Operational mise cache/state bookkeeping may occur; source, locks and installed tool bytes must remain unchanged. Client task success or a task named `yolo-check` cannot replace the YOLO validator.

A combined pass establishes only the tested environment inputs. Model access/availability/budget, repository/App authority, trusted gates, writer ownership and actual L2 delivery still require the runner's launch/qualification checks. Environment repair cannot grant access, create credentials or weaken checks.
